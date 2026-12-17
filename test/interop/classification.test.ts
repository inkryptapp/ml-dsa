// Which native behavior skips, fails or passes a check. A stand-in for `crypto.subtle`, backed by
// the installed package, gives the same answers on every runtime, so each test can withhold or
// break one operation.
import { describe, expect, test } from "vitest";

import { PARAMETER_SETS, type ParameterSet } from "../inventory/model.ts";
import { EXPORT_NAMES, freshPackage } from "../package/load.ts";
import { flipped } from "../package/verify-cases.ts";
import { CHECKS, type Check, type NativeSubtle, type Outcome, runCheck } from "./webcrypto.ts";

const installed = await freshPackage();
const [PUBLIC_KEYS, PACKAGE_SIGNS, NATIVE_SIGNS] = CHECKS;

function parameterSet(name: string): ParameterSet {
  const set = PARAMETER_SETS.find((candidate) => candidate === name);
  if (set === undefined) {
    throw new DOMException("Unrecognized algorithm name", "NotSupportedError");
  }
  return set;
}

function key(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new TypeError("not a key");
  }
  return value;
}

/** A complete implementation whose keys are their raw bytes. */
function working(set: ParameterSet): Required<NativeSubtle> {
  const { keygen, sign, verify } = installed[EXPORT_NAMES[set]];
  return {
    // Like WebIDL, checks the key format before it looks at the algorithm.
    importKey: async (format, keyData, algorithm) => {
      if (!["raw", "raw-seed", "raw-public"].includes(format)) {
        throw new TypeError(`${format} is not a KeyFormat`);
      }
      parameterSet(algorithm);
      return keyData.slice();
    },
    getPublicKey: async (privateKey) => keygen(key(privateKey)),
    exportKey: async (_format, publicKey) => key(publicKey).slice().buffer,
    sign: async ({ context }, privateKey, message) => {
      const randomness = new Uint8Array(32).fill(1);
      return sign({ seed: key(privateKey), message, context, randomness }).buffer;
    },
    verify: async ({ context }, publicKey, signature, message) =>
      verify({ publicKey: key(publicKey), signature, message, context }),
  };
}

type Outcomes = Record<Check, Outcome>;

/** Runs every check of one set against the working implementation with some operations replaced. */
async function outcomes(
  replaced: Partial<Record<keyof NativeSubtle, unknown>>,
  { required = false, set = "ML-DSA-65" }: { required?: boolean; set?: ParameterSet } = {},
): Promise<Outcomes> {
  const subtle: NativeSubtle = Object.assign(working(set), replaced);
  const mlDsa = installed[EXPORT_NAMES[set]];
  const run = (check: Check) => runCheck({ set, check, mlDsa, subtle, required });
  return {
    [PUBLIC_KEYS]: await run(PUBLIC_KEYS),
    [PACKAGE_SIGNS]: await run(PACKAGE_SIGNS),
    [NATIVE_SIGNS]: await run(NATIVE_SIGNS),
  };
}

const passed: Outcome = { result: "passed", reason: "" };
const withResult = (result: Outcome["result"], reason: string) => ({
  result,
  reason: expect.stringContaining(reason),
});

/** An operation that rejects with `error`. */
const rejecting = (error: unknown) => () => Promise.reject(error);
const notSupported = () => new DOMException("Not implemented", "NotSupportedError");

test.for(PARAMETER_SETS)("a complete implementation of %s passes every check", async (set) => {
  expect(await outcomes({}, { set, required: true })).toEqual({
    [PUBLIC_KEYS]: passed,
    [PACKAGE_SIGNS]: passed,
    [NATIVE_SIGNS]: passed,
  });
});

/** The working importKey, given the format that `rename` returns. */
function importing(rename: (format: string) => string): NativeSubtle["importKey"] {
  const { importKey } = working("ML-DSA-65");
  return (format, ...rest) => importKey(rename(format), ...rest);
}

/** Each row lacks one capability. `affected` lists the checks that need it. */
const MISSING: readonly (readonly [
  name: string,
  replaced: Partial<Record<keyof NativeSubtle, unknown>>,
  affected: readonly Check[],
  reason: string,
])[] = [
  ["importKey", { importKey: rejecting(notSupported()) }, CHECKS, "importKey"],
  [
    "the raw-seed format",
    { importKey: importing((format) => (format === "raw-seed" ? "raw-unknown" : format)) },
    [PUBLIC_KEYS, NATIVE_SIGNS],
    "importKey raw-seed: TypeError",
  ],
  [
    "the raw-public format",
    { importKey: importing((format) => (format === "raw-public" ? "raw-unknown" : format)) },
    [PACKAGE_SIGNS],
    "importKey raw-public: TypeError",
  ],
  ["getPublicKey", { getPublicKey: undefined }, [PUBLIC_KEYS], "getPublicKey"],
  ["exportKey", { exportKey: rejecting(notSupported()) }, [PUBLIC_KEYS], "exportKey raw-public"],
  ["sign", { sign: rejecting(notSupported()) }, [NATIVE_SIGNS], "sign: NotSupportedError"],
  ["verify", { verify: rejecting(notSupported()) }, [PACKAGE_SIGNS], "verify: NotSupportedError"],
];

describe.for(MISSING)("without %s", ([, replaced, affected, reason]) => {
  test("skips only the affected checks and names the operation", async () => {
    const results = await outcomes(replaced);

    for (const check of CHECKS) {
      expect(results[check], check).toEqual(
        affected.includes(check) ? withResult("skipped", reason) : passed,
      );
    }
  });

  test("fails the affected checks on a required runtime", async () => {
    const results = await outcomes(replaced, { required: true });

    for (const check of CHECKS) {
      expect(results[check], check).toEqual(
        affected.includes(check) ? withResult("failed", reason) : passed,
      );
    }
  });
});

/** Each row breaks one operation in a way that does not show missing support. */
const BROKEN: readonly (readonly [
  name: string,
  replaced: Partial<Record<keyof NativeSubtle, unknown>>,
  affected: readonly Check[],
  reason: string,
])[] = [
  [
    "importKey rejects a format it knows with a TypeError",
    {
      importKey: async (format: string, keyData: Uint8Array, algorithm: string) => {
        parameterSet(algorithm);
        throw new TypeError(`cannot import ${keyData.length} bytes as ${format}`);
      },
    },
    CHECKS,
    "cannot import",
  ],
  [
    "importKey rejects everything with a TypeError",
    { importKey: rejecting(new TypeError("Type error")) },
    CHECKS,
    "Type error",
  ],
  [
    "importKey rejects with a DataError",
    { importKey: rejecting(new DOMException("Invalid keyData", "DataError")) },
    CHECKS,
    "DataError",
  ],
  [
    "sign rejects with a TypeError",
    { sign: rejecting(new TypeError("Type error")) },
    [NATIVE_SIGNS],
    "sign: TypeError",
  ],
  [
    "sign rejects with an ordinary error named NotSupportedError",
    { sign: rejecting(Object.assign(new Error("Failed"), { name: "NotSupportedError" })) },
    [NATIVE_SIGNS],
    "sign: NotSupportedError",
  ],
  [
    "verify rejects with an OperationError",
    { verify: rejecting(new DOMException("Failed", "OperationError")) },
    [PACKAGE_SIGNS],
    "verify: OperationError",
  ],
  [
    "only the verification without context is not supported",
    {
      verify: async ({ context }: { context?: Uint8Array }) => {
        if (context === undefined) {
          throw notSupported();
        }
        return true;
      },
    },
    [PACKAGE_SIGNS],
    "NotSupportedError",
  ],
  [
    "verify accepts everything, which fails both controls",
    { verify: async () => true },
    [PACKAGE_SIGNS],
    "without context returned true instead of false; verification with one context bit changed",
  ],
  ["verify rejects everything", { verify: async () => false }, [PACKAGE_SIGNS], "signed context"],
  [
    "verify ignores the last context byte",
    {
      verify: async ({ context }: { context?: Uint8Array }) => context?.[1] === 0xff,
    },
    [PACKAGE_SIGNS],
    "one context bit changed",
  ],
  [
    "sign returns an invalid signature",
    { sign: async () => new ArrayBuffer(3309) },
    [NATIVE_SIGNS],
    "signed context",
  ],
  [
    "the native public key has one bit changed",
    { exportKey: async (_: string, publicKey: unknown) => flipped(key(publicKey), 1951).buffer },
    [PUBLIC_KEYS],
    "public key differs",
  ],
  [
    "the native public key is one byte short",
    { exportKey: async (_: string, publicKey: unknown) => key(publicKey).slice(1).buffer },
    [PUBLIC_KEYS],
    "public key differs",
  ],
];

test.for(BROKEN)("%s: fails, never skips", async ([, replaced, affected, reason]) => {
  const results = await outcomes(replaced);

  for (const check of CHECKS) {
    expect(results[check], check).toEqual(
      affected.includes(check) ? withResult("failed", reason) : passed,
    );
  }
});

test("an error from the package fails, whatever its name", async () => {
  const mlDsa = {
    ...installed.mlDsa65,
    keygen: () => {
      throw notSupported();
    },
  };
  const set = "ML-DSA-65";

  for (const check of CHECKS) {
    expect(
      await runCheck({ set, check, mlDsa, subtle: working(set), required: false }),
      check,
    ).toEqual(withResult("failed", "NotSupportedError"));
  }
});
