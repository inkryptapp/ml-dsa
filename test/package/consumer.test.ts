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
type Operation = "keygen" | "sign" | "verify";

export type Surface = Holds<[
  Exact<keyof typeof all, "mlDsa44" | "mlDsa65" | "mlDsa87">,
  Exact<[MlDsa["seedBytes"], MlDsa["randomnessBytes"]], [32, 32]>,
  Exact<[MlDsa["publicKeyBytes"], MlDsa["signatureBytes"]], [number, number]>,
  // Whole function types, since Parameters and ReturnType see only the last overload.
  Exact<MlDsa["keygen"], (seed: Uint8Array) => Uint8Array<ArrayBuffer>>,
  Exact<MlDsa["sign"], (options: SignOptions) => Uint8Array<ArrayBuffer>>,
  Exact<MlDsa["verify"], (options: VerifyOptions) => boolean>,
  Exact<Pick<typeof mlDsa44, Operation>, Pick<MlDsa, Operation>>,
  Exact<Pick<typeof mlDsa65, Operation>, Pick<MlDsa, Operation>>,
  Exact<Pick<typeof mlDsa87, Operation>, Pick<MlDsa, Operation>>,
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
  Exact<
    keyof MlDsa,
    "seedBytes" | "randomnessBytes" | "publicKeyBytes" | "signatureBytes" | "keygen" | "sign" | "verify"
  >,
]>;

const sets: readonly MlDsa[] = [mlDsa44, mlDsa65, mlDsa87];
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
  signOptions.seed[0] = 1;
}
const { keygen } = mlDsa65;
export const publicKey: Uint8Array<ArrayBuffer> = keygen(new Uint8Array(32));
export const fromShared: Uint8Array<ArrayBuffer> = mlDsa44.keygen(new Uint8Array(new SharedArrayBuffer(32)));

const { verify } = mlDsa65;
const verifyOptions: VerifyOptions = {
  publicKey,
  message: new Uint8Array(),
  signature: new Uint8Array(3309),
  context: undefined,
};
export const valid: boolean = verify(verifyOptions);
export const withoutContext: boolean = verify({ publicKey, message: publicKey, signature: publicKey });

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

/** The files of the ES libraries, including those that they reference. */
const ES_LIBRARIES = String.raw`lib\.(es5|es20\d\d(\.\w+)*|decorators(\.legacy)?)\.d\.ts`;

/** Each consumer, its libraries and the names of the library files that it may load. */
const CONSUMERS = [
  [
    "only the ES libraries",
    PORTABLE,
    ["ES2022", "ES2024.ArrayBuffer"],
    new RegExp(`^${ES_LIBRARIES}$`),
  ],
  [
    "the DOM library",
    PAGE,
    ["ES2022", "ES2024.ArrayBuffer", "DOM"],
    new RegExp(`^(${ES_LIBRARIES}|lib\\.dom\\.d\\.ts)$`),
  ],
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

  test("runs the expected compiler", () => {
    expect(runTsc("--version").output.trim()).toMatch(version);
  });

  test.for(CONSUMERS)("compiles a strict consumer with %s", ([library, code, lib, libraries]) => {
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

    expect(runTsc("--project", directory)).toEqual({ status: 0, output: "" });
    // The declarations reference no other files, such as host libraries.
    const loaded = runTsc("--listFilesOnly", "--project", directory)
      .output.trim()
      .split("\n")
      .map((file) => basename(file));
    expect(loaded.filter((file) => !libraries.test(file)).sort()).toEqual([
      "consumer.ts",
      "index.d.ts",
    ]);
  });
});
