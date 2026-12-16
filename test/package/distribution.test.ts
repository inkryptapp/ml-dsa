import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, inject, test } from "vitest";

import { mldsaWasmBase64 } from "../../src/generated/mldsa-wasm.ts";

const root = join(import.meta.dirname, "..", "..");
const consumerDir = inject("consumerDir");
const installed = join(consumerDir, "node_modules", "ml-dsa");

describe("installed tarball", () => {
  test("contains only the manifest, the README, one root module and its declarations", () => {
    const files = readdirSync(installed, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(installed, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
      .sort();

    expect(files).toEqual(["README.md", "dist/index.d.ts", "dist/index.js", "package.json"]);
  });

  test("has no runtime dependencies and requires Node.js 22 or later", () => {
    const manifest: unknown = JSON.parse(readFileSync(join(installed, "package.json"), "utf8"));

    expect(manifest).toMatchObject({
      type: "module",
      engines: { node: ">=22" },
      exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } },
    });
    for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
      expect(manifest, field).not.toHaveProperty(field);
    }
  });

  test("embeds the committed WebAssembly module in a module that imports nothing", () => {
    const code = readFileSync(join(installed, "dist", "index.js"), "utf8");

    expect(code.split(mldsaWasmBase64)).toHaveLength(2);
    // Static imports and re-exports start a line; dynamic imports and require can be anywhere.
    expect(code).not.toMatch(
      /^\s*import\b|^\s*export\b[^;]*\bfrom\b|\bimport\s*\(|\brequire\s*\(/m,
    );
  });

  test("declares the public contract for a strict consumer with no host types", () => {
    writeFileSync(
      join(consumerDir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          exactOptionalPropertyTypes: true,
          noUncheckedIndexedAccess: true,
          target: "ES2022",
          lib: ["ES2022", "ES2024.ArrayBuffer", "WebWorker"],
          types: [],
          module: "nodenext",
          noEmit: true,
          skipLibCheck: false,
        },
        files: ["consumer.ts"],
      }),
    );
    writeFileSync(
      join(consumerDir, "consumer.ts"),
      `import type { SignOptions } from "ml-dsa";
import * as all from "ml-dsa";
import { type MlDsa, mlDsa44, mlDsa65, mlDsa87 } from "ml-dsa";
import type { VerifyOptions } from "ml-dsa";

const sets: readonly MlDsa[] = [mlDsa44, mlDsa65, mlDsa87];
const lengths: readonly [32, 32, number, number] = [
  sets[0]?.seedBytes ?? 32,
  sets[0]?.randomnessBytes ?? 32,
  sets[0]?.publicKeyBytes ?? 0,
  sets[0]?.signatureBytes ?? 0,
];
const literals: readonly [1312, 2420, 1952, 3309, 2592, 4627, 32, 32] = [
  mlDsa44.publicKeyBytes,
  mlDsa44.signatureBytes,
  mlDsa65.publicKeyBytes,
  mlDsa65.signatureBytes,
  mlDsa87.publicKeyBytes,
  mlDsa87.signatureBytes,
  mlDsa87.seedBytes,
  mlDsa87.randomnessBytes,
];
{
  const { sign } = mlDsa65;
  const seed = new Uint8Array(32);
  const message = new Uint8Array(new SharedArrayBuffer(3));
  const randomness = new Uint8Array(32);
  const signOptions: SignOptions = { seed, message, randomness, context: undefined };
  const signature: Uint8Array<ArrayBuffer> = sign(signOptions);
  const signatures: readonly Uint8Array<ArrayBuffer>[] = sets.map((set) =>
    set.sign({ seed, message, randomness, context: new Uint8Array(1) }),
  );

  // @ts-expect-error The options are readonly.
  signOptions.seed = seed;
  // @ts-expect-error randomness is required.
  sign({ seed, message });
  // @ts-expect-error There is no deterministic mode.
  sign({ seed, message, randomness: "deterministic" });
  // @ts-expect-error null is not a context.
  sign({ seed, message, randomness, context: null });
}
const { keygen } = mlDsa65;
const publicKey: Uint8Array<ArrayBuffer> = keygen(new Uint8Array(32));
const fromShared: Uint8Array<ArrayBuffer> = mlDsa44.keygen(new Uint8Array(new SharedArrayBuffer(32)));

const { verify } = mlDsa65;
const verifyOptions: VerifyOptions = {
  publicKey,
  message: new Uint8Array(),
  signature: new Uint8Array(3309),
  context: undefined,
};
export const valid: boolean = verify(verifyOptions);
export const withoutContext: boolean = verify({ publicKey, message: publicKey, signature: publicKey });
// @ts-expect-error The options are readonly.
verifyOptions.message = publicKey;
// @ts-expect-error verify requires a signature.
verify({ publicKey, message: publicKey });

// @ts-expect-error The lengths are readonly.
mlDsa44.publicKeyBytes = 1312;
// @ts-expect-error The root has no default export.
all.default;
// @ts-expect-error keygen takes a seed.
keygen();

export { fromShared, lengths, literals, publicKey };
`,
    );

    const tsc = join(root, "node_modules", "typescript", "bin", "tsc");
    expect(
      execFileSync(process.execPath, [tsc, "--project", consumerDir], { encoding: "utf8" }),
    ).toBe("");
  });
});
