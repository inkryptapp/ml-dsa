// Initialization, cleanup and recovery of the installed package, observed through private
// Node.js access to its WebAssembly (see private.ts).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, inject, onTestFinished, test, vi } from "vitest";

import { mldsaWasmBase64 } from "../../src/generated/mldsa-wasm.ts";
import { loadPinnedInventory } from "../inventory/inventory.ts";
import { PARAMETER_SETS, type ParameterSet } from "../inventory/model.ts";
import { EXPORT_NAMES, type Package, freshPackage } from "./load.ts";
import {
  type Observed,
  C_ERRORS,
  WIPES,
  expectAggregated,
  failCleanup,
  failCopyIn,
  failCopyOut,
  intercept,
  onlyInstance,
  prefill,
  sameBytes,
  thrownBy,
  withExports,
} from "./private.ts";
import { signedMessage } from "./verify-cases.ts";

const KEYPAIR = {
  "ML-DSA-44": "mldsa44_keypair_internal",
  "ML-DSA-65": "mldsa65_keypair_internal",
  "ML-DSA-87": "mldsa87_keypair_internal",
} as const;

/** The first pinned ACVP keyGen case of each set. */
const known = new Map<ParameterSet, { seed: Uint8Array; publicKey: Uint8Array }>();
for (const vector of loadPinnedInventory().applicable) {
  if (vector.kind === "acvp-keygen" && !known.has(vector.location.parameterSet)) {
    known.set(vector.location.parameterSet, vector);
  }
}

function knownAnswer(set: ParameterSet): { seed: Uint8Array; publicKey: Uint8Array } {
  const vector = known.get(set);
  if (vector === undefined) {
    throw new Error(`no ACVP keyGen case for ${set}`);
  }
  return { seed: vector.seed, publicKey: new Uint8Array(vector.publicKey) };
}

function keygenOf(exports: Package, set: ParameterSet): (seed: Uint8Array) => Uint8Array {
  return exports[EXPORT_NAMES[set]].keygen;
}

/**
 * Fills the stack and everything from the heap base of a new instance with nonzero bytes and
 * returns a copy of its whole memory, so that any later write or wipe shows.
 */
function scribble({ memory, stackLow, stackHigh, heapBase }: Observed): Uint8Array {
  memory.fill(0xa5, stackLow, stackHigh);
  memory.fill(0xa5, heapBase);
  return memory.slice();
}

/** Checks a full keygen through `exports` against the pinned answer. */
function expectWorking(exports: Package, set: ParameterSet): void {
  const { seed, publicKey } = knownAnswer(set);
  expect(keygenOf(exports, set)(seed)).toEqual(publicKey);
}

describe("initialization", () => {
  test("validates without compiling, then compiles the embedded bytes once for all sets", async () => {
    const interception = intercept();
    const exports = await freshPackage();

    expect(() => exports.mlDsa44.keygen(new Uint8Array(31))).toThrow(RangeError);
    expect(interception.compiled).toEqual([]);
    for (const set of PARAMETER_SETS) {
      expectWorking(exports, set);
    }

    expect(interception.compiled).toEqual([new Uint8Array(Buffer.from(mldsaWasmBase64, "base64"))]);
    expect(interception.instances).toHaveLength(1);
    // The bytes come from the packed module the consumer installed, not from these sources.
    const packed = readFileSync(fileURLToPath(inject("entryUrl")), "utf8");
    expect(packed).toContain(Buffer.concat(interception.compiled).toString("base64"));
  });

  test("keeps each ES module instance independent", async () => {
    const interception = intercept();
    const first = await freshPackage();
    const second = await freshPackage();

    expectWorking(first, "ML-DSA-44");
    expectWorking(second, "ML-DSA-44");

    expect(interception.compiled).toHaveLength(2);
  });

  test("propagates a failed first compilation unchanged and starts over next time", async () => {
    const failure = new Error("compilation blocked");
    const interception = intercept({
      beforeCompile: () => {
        throw failure;
      },
    });
    const exports = await freshPackage();
    const { seed } = knownAnswer("ML-DSA-65");

    expect(thrownBy(() => exports.mlDsa65.keygen(seed))).toBe(failure);
    expect(thrownBy(() => exports.mlDsa65.keygen(seed))).toBe(failure);
    delete interception.hooks.beforeCompile;
    expectWorking(exports, "ML-DSA-65");

    expect(interception.compiled).toHaveLength(3);
  });

  test("caches neither the module nor the instance after a failed first instantiation", async () => {
    const failure = new WebAssembly.LinkError("instantiation failed");
    const interception = intercept({
      exports: () => {
        throw failure;
      },
    });
    const exports = await freshPackage();

    expect(thrownBy(() => exports.mlDsa87.keygen(new Uint8Array(32)))).toBe(failure);
    delete interception.hooks.exports;
    expectWorking(exports, "ML-DSA-87");

    expect(interception.compiled).toHaveLength(2);
    expect(interception.instances).toHaveLength(2);
  });

  test("propagates a failed replacement instantiation unchanged, then recovers from the compiled module", async () => {
    const thrown = new WebAssembly.RuntimeError("unreachable");
    const failure = new WebAssembly.LinkError("replacement failed");
    let created = 0;
    const interception = intercept({
      exports: (real) => {
        created += 1;
        if (created === 1) {
          return withExports(real, {
            [KEYPAIR["ML-DSA-65"]]: () => {
              throw thrown;
            },
          });
        }
        if (created === 2) {
          throw failure;
        }
        return real.exports;
      },
    });
    const exports = await freshPackage();
    const { seed } = knownAnswer("ML-DSA-65");
    expect(thrownBy(() => exports.mlDsa65.keygen(seed))).toBe(thrown);
    const decoded = vi.spyOn(globalThis, "atob");
    onTestFinished(() => decoded.mockRestore());

    expect(thrownBy(() => exports.mlDsa65.keygen(seed))).toBe(failure);
    expect(interception.instances).toHaveLength(2);
    expectWorking(exports, "ML-DSA-65");

    expect(decoded).not.toHaveBeenCalled();
    expect(interception.compiled).toHaveLength(1);
    expect(interception.instances).toHaveLength(3);
  });

  test("checks the layout of a replacement before copying, then recovers from the compiled module", async () => {
    const thrown = new WebAssembly.RuntimeError("unreachable");
    let untouched: Uint8Array | undefined;
    const interception = intercept({
      exports: (real) => {
        if (interception.instances.length === 1) {
          return withExports(real, {
            [KEYPAIR["ML-DSA-44"]]: () => {
              throw thrown;
            },
          });
        }
        if (interception.instances.length === 2) {
          untouched = scribble(real);
          return withExports(real, {
            __heap_base: new WebAssembly.Global({ value: "i32" }, real.memory.length - 4096),
          });
        }
        return real.exports;
      },
    });
    const exports = await freshPackage();
    const { seed } = knownAnswer("ML-DSA-44");
    expect(thrownBy(() => exports.mlDsa44.keygen(seed))).toBe(thrown);

    expect(() => exports.mlDsa44.keygen(seed)).toThrow(Error);
    expect(sameBytes(interception.instances[1]?.memory, untouched)).toBe(true);
    expectWorking(exports, "ML-DSA-44");

    expect(interception.compiled).toHaveLength(1);
    expect(interception.instances).toHaveLength(3);
  });

  const LAYOUT_DEFECTS: readonly (readonly [
    string,
    (real: Observed) => Readonly<Record<string, WebAssembly.ExportValue>>,
  ])[] = [
    [
      "a workspace that ends beyond memory",
      (real) => ({
        __heap_base: new WebAssembly.Global({ value: "i32" }, real.memory.length - 4096),
      }),
    ],
    [
      "a stack that overlaps static data",
      (real) => ({ __stack_high: new WebAssembly.Global({ value: "i32" }, real.heapBase + 16) }),
    ],
    [
      "an empty stack",
      (real) => ({ __stack_high: new WebAssembly.Global({ value: "i32" }, real.stackLow) }),
    ],
    [
      "a heap base that is not an integer",
      (real) => ({ __heap_base: new WebAssembly.Global({ value: "f64" }, real.heapBase + 0.5) }),
    ],
    ["a missing memory", () => ({ memory: new WebAssembly.Global({ value: "i32" }, 0) })],
  ];

  test.for(LAYOUT_DEFECTS)(
    "rejects %s before copying anything, then recovers",
    async ([, defect]) => {
      let untouched: Uint8Array | undefined;
      const interception = intercept({
        exports: (real) => {
          untouched = scribble(real);
          return withExports(real, defect(real));
        },
      });
      const exports = await freshPackage();
      const { seed } = knownAnswer("ML-DSA-44");

      expect(() => exports.mlDsa44.keygen(seed)).toThrow(Error);
      expect(sameBytes(interception.instances[0]?.memory, untouched)).toBe(true);
      delete interception.hooks.exports;
      expectWorking(exports, "ML-DSA-44");

      expect(interception.compiled).toHaveLength(2);
    },
  );
});

describe("reuse", () => {
  test("clears after every operation of every set and reuses one instance throughout", async () => {
    const interception = intercept();
    const exports = await freshPackage();
    expectWorking(exports, "ML-DSA-44");
    const instance = onlyInstance(interception.instances);

    for (const set of PARAMETER_SETS) {
      const { sign, verify, keygen } = exports[EXPORT_NAMES[set]];
      const signed = signedMessage(set);
      const { seed, publicKey } = knownAnswer(set);
      const { message, context } = signed;
      const options = { seed, message, context, randomness: new Uint8Array(32).fill(3) };
      let expectCleared = prefill(instance, signed.message.length);
      expect(verify(signed), set).toBe(true);
      expectCleared();
      expectCleared = prefill(instance, signed.message.length);
      const signature = sign(options);
      expectCleared();
      expectCleared = prefill(instance);
      expect(keygen(seed), set).toEqual(publicKey);
      expectCleared();
      expect(verify({ ...signed, publicKey, signature }), set).toBe(true);
    }

    expect(interception.instances).toHaveLength(1);
  });
});

describe.for(PARAMETER_SETS)("%s keygen cleanup", (set) => {
  test("clears the whole stack and the workspace and keeps static data after success", async () => {
    const interception = intercept();
    const exports = await freshPackage();
    expectWorking(exports, set);
    const instance = onlyInstance(interception.instances);
    const buffer = instance.memory.buffer;
    const expectCleared = prefill(instance);

    expectWorking(exports, set);

    expectCleared();
    expect(instance.memory.buffer).toBe(buffer);
    expect(instance.memory.buffer.byteLength).toBe(buffer.byteLength);
    expect(interception.instances).toHaveLength(1);
  });

  test("clears and reuses the instance after any returned C error, without a retry", async () => {
    let result: number | undefined;
    let calls = 0;
    const interception = intercept({
      exports: (real) => {
        const keypair = real.exports[KEYPAIR[set]];
        if (typeof keypair !== "function") {
          throw new Error("no keypair export");
        }
        return withExports(real, {
          [KEYPAIR[set]]: (...args: number[]) => {
            calls += 1;
            const status: unknown = keypair(...args);
            return result ?? status;
          },
        });
      },
    });
    const exports = await freshPackage();
    expectWorking(exports, set);
    const instance = onlyInstance(interception.instances);
    for (const code of C_ERRORS) {
      const expectCleared = prefill(instance);
      result = code;
      calls = 0;

      const error = thrownBy(() => keygenOf(exports, set)(knownAnswer(set).seed));

      expect(error, `${code}`).toBeInstanceOf(Error);
      expect(error, `${code}`).not.toBeInstanceOf(TypeError);
      expect(error, `${code}`).not.toBeInstanceOf(RangeError);
      expect(calls, `${code}`).toBe(1);
      expectCleared();
    }
    result = undefined;
    expectWorking(exports, set);
    expect(interception.instances).toHaveLength(1);
  });

  test.for([
    ["a WebAssembly.RuntimeError", () => new WebAssembly.RuntimeError("unreachable")],
    ["a TypeError", () => new TypeError("thrown by the export")],
  ] as const)(
    "clears, retires the instance and propagates %s from the export unchanged",
    async ([, make]) => {
      const failure = make();
      let calls = 0;
      let fail = false;
      const interception = intercept({
        exports: (real) => {
          const keypair = real.exports[KEYPAIR[set]];
          if (typeof keypair !== "function") {
            throw new Error("no keypair export");
          }
          return withExports(real, {
            [KEYPAIR[set]]: (...args: number[]) => {
              calls += 1;
              const status: unknown = keypair(...args);
              if (fail) {
                throw failure;
              }
              return status;
            },
          });
        },
      });
      const exports = await freshPackage();
      const { seed } = knownAnswer(set);
      expectWorking(exports, set);
      const retired = onlyInstance(interception.instances);
      const expectCleared = prefill(retired);
      fail = true;

      expect(thrownBy(() => keygenOf(exports, set)(seed))).toBe(failure);
      expect(calls).toBe(2);
      expectCleared();

      fail = false;
      expectWorking(exports, set);
      expect(interception.compiled).toHaveLength(1);
      expect(interception.instances).toHaveLength(2);
    },
  );

  test.for(WIPES)(
    "throws and retires the instance when the %s wipe fails after success",
    async (wipe) => {
      const interception = intercept();
      const exports = await freshPackage();
      const cleanup = failCleanup(interception, wipe);

      const error = thrownBy(() => keygenOf(exports, set)(knownAnswer(set).seed));

      expectAggregated(error, [cleanup.error]);
      cleanup.restore();
      expectWorking(exports, set);

      expect(interception.compiled).toHaveLength(1);
      expect(interception.instances).toHaveLength(2);
    },
  );

  test("leaves memory untouched when validation rejects the seed", async () => {
    const interception = intercept();
    const exports = await freshPackage();
    expectWorking(exports, set);
    const instance = onlyInstance(interception.instances);
    instance.memory.fill(0xa5);
    const before = instance.memory.slice();

    for (const seed of [new Uint8Array(31), new Uint8Array(33), new Uint16Array(16)]) {
      expect(() => Reflect.apply(keygenOf(exports, set), undefined, [seed])).toThrow(Error);
    }

    expect(sameBytes(instance.memory, before)).toBe(true);
  });

  test.for(["a partial seed copy", "a failed public key copy"] as const)(
    "clears after %s and reuses the instance, even for a WebAssembly.RuntimeError",
    async (path) => {
      const interception = intercept();
      const exports = await freshPackage();
      expectWorking(exports, set);
      const instance = onlyInstance(interception.instances);
      const { seed } = knownAnswer(set);
      const expectCleared = prefill(instance);
      // Only the call site decides retirement, so this class from a copy keeps the instance.
      const failure = new WebAssembly.RuntimeError("injected copy failure");
      if (path === "a partial seed copy") {
        failCopyIn(instance, seed, failure);
      } else {
        failCopyOut(instance, failure);
      }

      expect(thrownBy(() => keygenOf(exports, set)(seed))).toBe(failure);
      expectCleared();

      expectWorking(exports, set);
      expect(interception.instances).toHaveLength(1);
    },
  );

  test.for(
    (["a failed public key copy", "an exception from the export"] as const).flatMap((path) =>
      WIPES.map((wipe) => [path, wipe] as const),
    ),
  )(
    "keeps the earlier exception and retires the instance when cleanup fails after %s in the %s wipe",
    async ([path, wipe]) => {
      const failure = new WebAssembly.RuntimeError("earlier failure");
      const interception = intercept({
        exports: (real) =>
          path === "an exception from the export"
            ? withExports(real, {
                [KEYPAIR[set]]: () => {
                  throw failure;
                },
              })
            : real.exports,
      });
      const exports = await freshPackage();
      if (path === "a failed public key copy") {
        expectWorking(exports, set);
        const instance = onlyInstance(interception.instances);
        failCopyOut(instance, failure);
      }
      const cleanup = failCleanup(interception, wipe);

      const error = thrownBy(() => keygenOf(exports, set)(knownAnswer(set).seed));

      expectAggregated(error, [failure, cleanup.error]);
      cleanup.restore();
      delete interception.hooks.exports;
      expectWorking(exports, set);
      expect(interception.compiled).toHaveLength(1);
      expect(interception.instances).toHaveLength(2);
    },
  );
});
