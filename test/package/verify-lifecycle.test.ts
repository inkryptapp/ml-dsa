// What verify stages, calls, clears and recovers from, observed through private Node.js access
// to the WebAssembly of the installed package (see private.ts).
import { describe, expect, test } from "vitest";

import { PARAMETER_SETS, type ParameterSet } from "../inventory/model.ts";
import { EXPORT_NAMES, type Package, freshPackage } from "./load.ts";
import {
  type Hooks,
  type Observed,
  C_ERRORS,
  WIPES,
  expectAggregated,
  failCleanup,
  failCopyIn,
  intercept,
  onlyInstance,
  prefill,
  sameBytes,
  thrownBy,
  withExports,
} from "./private.ts";
import { flipped, signedMessage } from "./verify-cases.ts";

const VERIFY = {
  "ML-DSA-44": "mldsa44_verify_internal",
  "ML-DSA-65": "mldsa65_verify_internal",
  "ML-DSA-87": "mldsa87_verify_internal",
} as const;

type VerifyCall = (real: Observed, args: readonly number[], run: () => unknown) => unknown;

/** Routes the calls of the set's verification function through `onCall`. */
function aroundVerify(set: ParameterSet, onCall: VerifyCall): Hooks {
  return {
    exports: (real) => {
      const verify = real.exports[VERIFY[set]];
      if (typeof verify !== "function") {
        throw new Error("no verify export");
      }
      return withExports(real, {
        [VERIFY[set]]: (...args: number[]) => onCall(real, args, () => verify(...args)),
      });
    },
  };
}

/** Checks that `exports` accepts a valid signature and rejects a changed message. */
function expectWorking(exports: Package, set: ParameterSet): void {
  const { verify } = exports[EXPORT_NAMES[set]];
  const options = signedMessage(set);
  expect(verify(options)).toBe(true);
  expect(verify({ ...options, message: options.message.subarray(1) })).toBe(false);
}

describe.for(PARAMETER_SETS)("%s verify call", (set) => {
  test("passes the original message and the pure prefix in disjoint slots", async () => {
    const { publicKey, message, context, signature } = signedMessage(set);
    const empty = new Uint8Array();
    const calls: { args: readonly number[]; staged: Uint8Array }[] = [];
    const { instances } = intercept(
      aroundVerify(set, (real, args, run) => {
        calls.push({ args, staged: real.memory.slice() });
        return run();
      }),
    );
    const { verify } = (await freshPackage())[EXPORT_NAMES[set]];

    const inputs = [
      { message, context },
      { message: empty, context: empty },
    ];
    for (const input of inputs) {
      verify({ publicKey, signature, ...input });
    }

    expect(calls).toHaveLength(2);
    for (const [index, { args, staged }] of calls.entries()) {
      const input = inputs[index];
      const [sig = 0, m = 0, mlen = 0, pre = 0, prelen = 0, pk = 0, externalMu] = args;
      const prefix = Uint8Array.of(0, input?.context.length ?? 0, ...(input?.context ?? []));
      expect(args).toHaveLength(7);
      expect(externalMu).toBe(0);
      expect(staged.slice(sig, sig + signature.length)).toEqual(signature);
      expect(staged.slice(pk, pk + publicKey.length)).toEqual(publicKey);
      expect(staged.slice(pre, pre + prelen)).toEqual(prefix);
      expect(staged.slice(m, m + mlen)).toEqual(input?.message);

      // Every range starts at or above the heap base and ends before the next one starts.
      let end = onlyInstance(instances).heapBase;
      for (const [start, length] of [
        [pk, publicKey.length],
        [sig, signature.length],
        [pre, prelen],
        [m, mlen],
      ] as const) {
        expect(start).toBeGreaterThanOrEqual(end);
        end = start + length;
      }
      expect(end).toBeLessThanOrEqual(staged.length);
    }
  });

  test("leaves memory untouched when validation decides the result", async () => {
    let calls = 0;
    const { instances } = intercept(
      aroundVerify(set, (_real, _args, run) => {
        calls += 1;
        return run();
      }),
    );
    const { verify } = (await freshPackage())[EXPORT_NAMES[set]];
    const options = signedMessage(set);
    expect(verify(options)).toBe(true);
    const { memory } = onlyInstance(instances);
    memory.fill(0xa5);
    const before = memory.slice();

    expect(() => verify({ ...options, message: new Uint8Array(1_048_576) })).toThrow(RangeError);
    expect(() => verify({ ...options, context: new Uint8Array(256) })).toThrow(RangeError);
    expect(verify({ ...options, publicKey: options.publicKey.subarray(1) })).toBe(false);
    expect(verify({ ...options, signature: options.signature.subarray(1) })).toBe(false);

    expect(sameBytes(memory, before)).toBe(true);
    expect(calls).toBe(1);
  });
});

describe.for(PARAMETER_SETS)("%s verify cleanup", (set) => {
  test("clears the stack and the workspace after a valid and an invalid signature", async () => {
    const { instances } = intercept();
    const { verify } = (await freshPackage())[EXPORT_NAMES[set]];
    const options = signedMessage(set);
    expect(verify(options)).toBe(true);
    const instance = onlyInstance(instances);

    const expectClearedAfterValid = prefill(instance, options.message.length);
    expect(verify(options)).toBe(true);
    expectClearedAfterValid();

    const expectClearedAfterInvalid = prefill(instance, options.message.length);
    expect(verify({ ...options, signature: flipped(options.signature) })).toBe(false);
    expectClearedAfterInvalid();
    expect(instances).toHaveLength(1);
  });

  test("throws Error for every C result but 0 and -6, without a retry, then reuses the instance", async () => {
    let result: number | undefined;
    let calls = 0;
    const { instances } = intercept(
      aroundVerify(set, (_real, _args, run) => {
        calls += 1;
        const actual = run();
        return result ?? actual;
      }),
    );
    const exports = await freshPackage();
    const { verify } = exports[EXPORT_NAMES[set]];
    const options = signedMessage(set);
    expectWorking(exports, set);

    for (const code of C_ERRORS.filter((error) => error !== -6)) {
      const expectCleared = prefill(onlyInstance(instances), options.message.length);
      result = code;
      calls = 0;

      const error = thrownBy(() => verify(options));

      expect(error, `${code}`).toBeInstanceOf(Error);
      expect(error, `${code}`).not.toBeInstanceOf(TypeError);
      expect(error, `${code}`).not.toBeInstanceOf(RangeError);
      expect(calls, `${code}`).toBe(1);
      expectCleared();
    }
    result = -6;
    calls = 0;
    expect(verify(options)).toBe(false);
    expect(calls).toBe(1);
    result = undefined;
    expectWorking(exports, set);
    expect(instances).toHaveLength(1);
  });

  test.for([
    ["a WebAssembly.RuntimeError", () => new WebAssembly.RuntimeError("unreachable")],
    ["a TypeError", () => new TypeError("thrown by the export")],
  ] as const)("clears, retires the instance and propagates %s unchanged", async ([, make]) => {
    const failure = make();
    let calls = 0;
    let fail = false;
    const { compiled, instances } = intercept(
      aroundVerify(set, (_real, _args, run) => {
        calls += 1;
        const result = run();
        if (fail) {
          throw failure;
        }
        return result;
      }),
    );
    const exports = await freshPackage();
    const { verify } = exports[EXPORT_NAMES[set]];
    const options = signedMessage(set);
    expect(verify(options)).toBe(true);
    const expectCleared = prefill(onlyInstance(instances), options.message.length);
    fail = true;

    expect(thrownBy(() => verify(options))).toBe(failure);
    expect(calls).toBe(2);
    expectCleared();

    fail = false;
    expectWorking(exports, set);
    expect(compiled).toHaveLength(1);
    expect(instances).toHaveLength(2);
  });

  test.for(
    (
      [
        ["a valid signature", (signature: Uint8Array) => signature],
        ["an invalid signature", flipped],
      ] as const
    ).flatMap(([what, change]) => WIPES.map((wipe) => [what, wipe, change] as const)),
  )(
    "throws and retires the instance when cleanup fails after %s in the %s wipe",
    async ([, wipe, change]) => {
      const interception = intercept();
      const exports = await freshPackage();
      const { verify } = exports[EXPORT_NAMES[set]];
      const options = signedMessage(set);
      const cleanup = failCleanup(interception, wipe);

      const error = thrownBy(() => verify({ ...options, signature: change(options.signature) }));

      expectAggregated(error, [cleanup.error]);
      cleanup.restore();
      expectWorking(exports, set);
      expect(interception.compiled).toHaveLength(1);
      expect(interception.instances).toHaveLength(2);
    },
  );

  test.for(["publicKey", "signature", "message", "context"] as const)(
    "clears a partial copy of the %s and reuses the instance",
    async (field) => {
      const { instances } = intercept();
      const exports = await freshPackage();
      const { verify } = exports[EXPORT_NAMES[set]];
      const options = signedMessage(set);
      expect(verify(options)).toBe(true);
      const instance = onlyInstance(instances);
      const expectCleared = prefill(instance, options.message.length);
      const failure = new Error("injected copy failure");
      failCopyIn(instance, options[field], failure);

      expect(thrownBy(() => verify(options))).toBe(failure);
      expectCleared();

      expectWorking(exports, set);
      expect(instances).toHaveLength(1);
    },
  );

  test.for(
    (["a failed copy", "an exception from the export"] as const).flatMap((path) =>
      WIPES.map((wipe) => [path, wipe] as const),
    ),
  )(
    "keeps the earlier exception and retires the instance when cleanup fails after %s in the %s wipe",
    async ([path, wipe]) => {
      const failure = new WebAssembly.RuntimeError("earlier failure");
      const interception = intercept(
        aroundVerify(set, (_real, _args, run) => {
          if (path === "an exception from the export") {
            throw failure;
          }
          return run();
        }),
      );
      const exports = await freshPackage();
      const { verify } = exports[EXPORT_NAMES[set]];
      const options = signedMessage(set);
      if (path === "a failed copy") {
        expect(verify(options)).toBe(true);
        failCopyIn(onlyInstance(interception.instances), options.signature, failure);
      }
      const cleanup = failCleanup(interception, wipe);

      const error = thrownBy(() => verify(options));

      expectAggregated(error, [failure, cleanup.error]);
      cleanup.restore();
      delete interception.hooks.exports;
      expectWorking(exports, set);
      expect(interception.compiled).toHaveLength(1);
      expect(interception.instances).toHaveLength(2);
    },
  );
});
