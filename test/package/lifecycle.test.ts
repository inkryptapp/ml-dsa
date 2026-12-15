// Initialization, cleanup and recovery of the installed package, observed through private
// Node.js access to its WebAssembly (see private.ts).
import { describe, expect, onTestFinished, test, vi } from "vitest";

import { mldsaWasmBase64 } from "../../src/generated/mldsa-wasm.ts";
import { loadPinnedInventory } from "../inventory/inventory.ts";
import { PARAMETER_SETS, type ParameterSet } from "../inventory/model.ts";
import { EXPORT_NAMES, type Package, freshPackage } from "./load.ts";
import { type Observed, failCleanup, intercept, thrownBy, withExports } from "./private.ts";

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

/** Checks a full keygen through `exports` against the pinned answer. */
function expectWorking(exports: Package, set: ParameterSet): void {
  const { seed, publicKey } = knownAnswer(set);
  expect(keygenOf(exports, set)(seed)).toEqual(publicKey);
}

/** Compares whole memory ranges; `toEqual` visits each byte in JavaScript, which is slow. */
function sameBytes(actual: Uint8Array | undefined, expected: Uint8Array | undefined): boolean {
  return actual !== undefined && expected !== undefined && Buffer.compare(actual, expected) === 0;
}

/** Fills the promised wipe ranges with nonzero bytes and returns a checker for them. */
function prefill(instance: Observed): () => void {
  const { memory, stackLow, stackHigh, heapBase, messageSlot } = instance;
  memory.fill(0xa5, stackLow, stackHigh);
  memory.fill(0xa5, heapBase, messageSlot);
  memory.fill(0x5a, messageSlot);
  const staticData = memory.slice(stackHigh, heapBase);
  const beyond = memory.slice(messageSlot);
  return () => {
    expect(memory.subarray(stackLow, stackHigh).every((byte) => byte === 0)).toBe(true);
    expect(memory.subarray(heapBase, messageSlot).every((byte) => byte === 0)).toBe(true);
    expect(sameBytes(memory.subarray(stackHigh, heapBase), staticData)).toBe(true);
    expect(sameBytes(memory.subarray(messageSlot), beyond)).toBe(true);
  };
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
          untouched = real.memory.slice();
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

describe.for(PARAMETER_SETS)("%s keygen cleanup", (set) => {
  test("clears the whole stack and the workspace and keeps static data after success", async () => {
    const interception = intercept();
    const exports = await freshPackage();
    expectWorking(exports, set);
    const [instance] = interception.instances;
    if (instance === undefined) {
      throw new Error("no instance");
    }
    const buffer = instance.memory.buffer;
    const expectCleared = prefill(instance);

    expectWorking(exports, set);

    expectCleared();
    expect(instance.memory.buffer).toBe(buffer);
    expect(instance.memory.buffer.byteLength).toBe(buffer.byteLength);
    expect(interception.instances).toHaveLength(1);
  });

  test("clears and reuses the instance after a returned C error", async () => {
    let result: number | undefined;
    const interception = intercept({
      exports: (real) => {
        const keypair = real.exports[KEYPAIR[set]];
        if (typeof keypair !== "function") {
          throw new Error("no keypair export");
        }
        return withExports(real, {
          [KEYPAIR[set]]: (...args: number[]) => {
            const status: unknown = keypair(...args);
            return result ?? status;
          },
        });
      },
    });
    const exports = await freshPackage();
    expectWorking(exports, set);
    const [instance] = interception.instances;
    if (instance === undefined) {
      throw new Error("no instance");
    }
    const expectCleared = prefill(instance);
    result = -1;

    const error = thrownBy(() => keygenOf(exports, set)(knownAnswer(set).seed));

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(TypeError);
    expect(error).not.toBeInstanceOf(RangeError);
    expectCleared();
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
      const [retired] = interception.instances;
      if (retired === undefined) {
        throw new Error("no instance");
      }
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

  test("throws and retires the instance when cleanup fails after success", async () => {
    const interception = intercept();
    const exports = await freshPackage();
    const cleanup = failCleanup(interception);

    expect(() => keygenOf(exports, set)(knownAnswer(set).seed)).toThrow(Error);
    cleanup.restore();
    expectWorking(exports, set);

    expect(interception.compiled).toHaveLength(1);
    expect(interception.instances).toHaveLength(2);
  });

  test("keeps the earlier exception when cleanup fails after an export throws", async () => {
    const failure = new WebAssembly.RuntimeError("unreachable");
    const interception = intercept({
      exports: (real) =>
        withExports(real, {
          [KEYPAIR[set]]: () => {
            throw failure;
          },
        }),
    });
    const exports = await freshPackage();
    failCleanup(interception);

    const error = thrownBy(() => keygenOf(exports, set)(knownAnswer(set).seed));

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBe(failure);
    expect(error instanceof AggregateError ? error.errors : []).toContain(failure);
  });
});
