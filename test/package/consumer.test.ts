// Compiles TypeScript consumers of the installed package against its published declarations,
// with the oldest supported and the current stable TypeScript.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { describe, expect, inject, test } from "vitest";

const root = join(import.meta.dirname, "..", "..");
const consumerDir = inject("consumerDir");

const COMPILERS = [
  ["TypeScript 5.7", "typescript-5.7", /^Version 5\.7\.\d+$/],
  ["the current stable TypeScript", "typescript", /^Version \d+\.\d+\.\d+$/],
] as const;

/** Holds only for two identical types. */
const EXACT =
  "type Exact<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;";

/** A consumer that compiles with the ES libraries alone, so without any host declarations. */
const PORTABLE = `import type { SignOptions } from "ml-dsa";
import * as all from "ml-dsa";
import { type MlDsa, mlDsa44, mlDsa65, mlDsa87 } from "ml-dsa";
import type { VerifyOptions } from "ml-dsa";

${EXACT}
/** Holds only if every check is true. */
type Holds<Checks extends readonly true[]> = Checks;
/** The members of a type, however it is declared. */
type Shape<T> = { [Key in keyof T]: T[Key] };

export type Surface = Holds<[
  Exact<keyof typeof all, "mlDsa44" | "mlDsa65" | "mlDsa87">,
  Exact<Shape<typeof mlDsa44>, Shape<MlDsa & { readonly publicKeyBytes: 1312; readonly signatureBytes: 2420 }>>,
  Exact<Shape<typeof mlDsa65>, Shape<MlDsa & { readonly publicKeyBytes: 1952; readonly signatureBytes: 3309 }>>,
  Exact<Shape<typeof mlDsa87>, Shape<MlDsa & { readonly publicKeyBytes: 2592; readonly signatureBytes: 4627 }>>,
  Exact<
    MlDsa,
    {
      readonly seedBytes: 32;
      readonly randomnessBytes: 32;
      readonly publicKeyBytes: number;
      readonly signatureBytes: number;
      readonly keygen: (seed: Uint8Array) => Uint8Array<ArrayBuffer>;
      readonly sign: (options: SignOptions) => Uint8Array<ArrayBuffer>;
      readonly verify: (options: VerifyOptions) => boolean;
    }
  >,
  Exact<
    SignOptions,
    {
      readonly seed: Uint8Array;
      readonly message: Uint8Array;
      readonly randomness: Uint8Array;
      readonly context?: Uint8Array | undefined;
    }
  >,
  Exact<
    VerifyOptions,
    {
      readonly publicKey: Uint8Array;
      readonly message: Uint8Array;
      readonly signature: Uint8Array;
      readonly context?: Uint8Array | undefined;
    }
  >,
]>;

export const sets: readonly MlDsa[] = [mlDsa44, mlDsa65, mlDsa87];
export const literals: readonly [1312, 2420, 1952, 3309, 2592, 4627, 32, 32] = [
  mlDsa44.publicKeyBytes,
  mlDsa44.signatureBytes,
  mlDsa65.publicKeyBytes,
  mlDsa65.signatureBytes,
  mlDsa87.publicKeyBytes,
  mlDsa87.signatureBytes,
  mlDsa87.seedBytes,
  mlDsa87.randomnessBytes,
];
// Exact ignores "this" parameters. Destructured calls reject them.
for (const { keygen, sign, verify } of [mlDsa44, mlDsa65, mlDsa87]) {
  const seed = new Uint8Array(32);
  const publicKey = keygen(seed);
  const signature = sign({ seed, message: seed, randomness: seed, context: undefined });
  verify({ publicKey, message: seed, signature, context: undefined });
}

// @ts-expect-error The lengths are readonly.
mlDsa44.publicKeyBytes = 1312;
`;

/** A page that hands both byte results to WebCrypto as they are. */
const PAGE = `import { mlDsa65 } from "ml-dsa";

const seed = crypto.getRandomValues(new Uint8Array(mlDsa65.seedBytes));
const message = new TextEncoder().encode("message");
const publicKey = mlDsa65.keygen(seed);
const signature = mlDsa65.sign({
  seed,
  message,
  randomness: crypto.getRandomValues(new Uint8Array(mlDsa65.randomnessBytes)),
});

export async function fingerprint(): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", publicKey);
}

export async function verifyNatively(key: CryptoKey): Promise<boolean> {
  return crypto.subtle.verify({ name: "ML-DSA-65" }, key, signature, message);
}
`;

/** Each consumer and its libraries. */
const CONSUMERS = [
  ["only the ES libraries", PORTABLE, ["ES2022", "ES2024.ArrayBuffer"]],
  ["the DOM library", PAGE, ["ES2022", "ES2024.ArrayBuffer", "DOM"]],
] as const;

describe.for(COMPILERS)("with %s", { timeout: 60_000 }, ([, compiler, version]) => {
  const tsc = join(root, "node_modules", compiler, "bin", "tsc");
  /** Runs the compiler. The result shows everything it printed. */
  const runTsc = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [tsc, ...args], {
      encoding: "utf8",
    });
    return { status, output: stdout + stderr };
  };

  /** The names of the files that a project loads. */
  const loadedBy = (project: string) =>
    runTsc("--listFilesOnly", "--project", project)
      .output.trim()
      .split("\n")
      .map((file) => basename(file));

  test("runs the expected compiler", () => {
    expect(runTsc("--version").output.trim()).toMatch(version);
  });

  test.for(CONSUMERS)("compiles a strict consumer with %s", ([library, code, lib]) => {
    const directory = join(consumerDir, "consumers", `${compiler} ${library}`.replaceAll(" ", "-"));
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "consumer.ts"), code);
    writeFileSync(
      join(directory, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          exactOptionalPropertyTypes: true,
          noUncheckedIndexedAccess: true,
          target: "ES2022",
          lib,
          types: [],
          module: "nodenext",
          noEmit: true,
          skipLibCheck: false,
        },
        files: ["consumer.ts"],
      }),
    );
    // The same project without the package.
    const baseline = join(directory, "baseline.json");
    writeFileSync(join(directory, "baseline.ts"), "export {};\n");
    writeFileSync(baseline, JSON.stringify({ extends: "./tsconfig.json", files: ["baseline.ts"] }));

    expect(runTsc("--project", directory)).toEqual({ status: 0, output: "" });
    // The declarations load no other files, such as further libraries.
    const libraries = loadedBy(baseline).filter((file) => file !== "baseline.ts");
    expect(libraries).toContain("lib.es2022.d.ts");
    expect(loadedBy(directory).sort()).toEqual([...libraries, "consumer.ts", "index.d.ts"].sort());
  });
});
