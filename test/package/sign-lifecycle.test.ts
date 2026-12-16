// Key expansion, C results and cleanup of signing, observed through private Node.js access to
// the WebAssembly of the installed package (see private.ts).
import { describe, expect, onTestFinished, test } from "vitest";

import { PARAMETER_SETS, type ParameterSet } from "../inventory/model.ts";
import { EXPORT_NAMES, freshPackage } from "./load.ts";
import { intercept, prefill, sameBytes, thrownBy, withExports } from "./private.ts";

const OPTIONS = {
  seed: new Uint8Array(32).fill(1),
  message: new Uint8Array(1000).fill(2),
  randomness: new Uint8Array(32).fill(3),
  context: new Uint8Array(200).fill(4),
};

const LEVELS = { "ML-DSA-44": "44", "ML-DSA-65": "65", "ML-DSA-87": "87" } as const;
const STAGES = ["keypair", "signature"] as const;
type Stage = (typeof STAGES)[number];

/**
 * Signs `OPTIONS` once with a fresh package, then fills the memory that the next call must clear
 * with nonzero bytes.
 */
async function prepare(name: ParameterSet) {
  const calls: Stage[] = [];
  const hooks: {
    /** Runs after each real C call and returns the result that the package sees. */
    after?: (stage: Stage, result: unknown) => unknown;
  } = {};
  const interception = intercept({
    exports: (real) =>
      withExports(
        real,
        Object.fromEntries(
          STAGES.map((stage) => {
            const exported = `mldsa${LEVELS[name]}_${stage}_internal`;
            const fn = real.exports[exported];
            if (typeof fn !== "function") {
              throw new Error(`no ${exported} export`);
            }
            const observed = (...args: number[]): unknown => {
              calls.push(stage);
              const result: unknown = fn(...args);
              return hooks.after === undefined ? result : hooks.after(stage, result);
            };
            return [exported, observed];
          }),
        ),
      ),
  });
  const { sign } = (await freshPackage())[EXPORT_NAMES[name]];
  const signature = sign(OPTIONS);
  const [instance] = interception.instances;
  if (instance === undefined) {
    throw new Error("no instance");
  }
  calls.length = 0;
  const expectCleared = prefill(instance, OPTIONS.message.length);
  return { sign, signature, calls, hooks, interception, instance, expectCleared };
}

describe.for(PARAMETER_SETS)("%s sign", (name) => {
  test("expands the seed on every call and clears both stages after success", async () => {
    const { sign, signature, calls, interception, expectCleared } = await prepare(name);

    expect(sameBytes(sign(OPTIONS), signature)).toBe(true);
    expectCleared();
    expect(sameBytes(sign(OPTIONS), signature)).toBe(true);
    expectCleared();

    expect(calls).toEqual(["keypair", "signature", "keypair", "signature"]);
    expect(interception.instances).toHaveLength(1);
  });

  test.for([
    ["keypair", -1],
    ["keypair", -4],
    ["signature", -1],
    ["signature", -4],
    ["signature", -6],
  ] as const)("stops, clears and throws when %s returns %i", async ([failing, code]) => {
    const { sign, signature, calls, hooks, interception, expectCleared } = await prepare(name);
    hooks.after = (stage, result) => (stage === failing ? code : result);

    const error = thrownBy(() => sign(OPTIONS));

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(TypeError);
    expect(error).not.toBeInstanceOf(RangeError);
    expect(calls).toEqual(STAGES.slice(0, STAGES.indexOf(failing) + 1));
    expectCleared();
    delete hooks.after;
    expect(sameBytes(sign(OPTIONS), signature)).toBe(true);
    expect(interception.instances).toHaveLength(1);
  });

  test.for(STAGES)(
    "clears and propagates an exception from %s unchanged, then signs on a new instance",
    async (failing) => {
      const { sign, signature, calls, hooks, interception, expectCleared } = await prepare(name);
      const failure = new WebAssembly.RuntimeError("unreachable");
      hooks.after = (stage, result) => {
        if (stage === failing) {
          throw failure;
        }
        return result;
      };

      expect(thrownBy(() => sign(OPTIONS))).toBe(failure);
      expect(calls).toEqual(STAGES.slice(0, STAGES.indexOf(failing) + 1));
      expectCleared();

      delete hooks.after;
      expect(sameBytes(sign(OPTIONS), signature)).toBe(true);
      expect(interception.compiled).toHaveLength(1);
      expect(interception.instances).toHaveLength(2);
    },
  );

  test.for(["seed", "message", "randomness", "context"] as const)(
    "clears a partial copy of the %s and reuses the instance",
    async (field) => {
      const { sign, signature, interception, instance, expectCleared } = await prepare(name);
      const failure = new Error("injected copy failure");
      const { set } = Uint8Array.prototype;
      const restore = () => Reflect.deleteProperty(Uint8Array.prototype, "set");
      onTestFinished(() => void restore());
      Object.defineProperty(Uint8Array.prototype, "set", {
        configurable: true,
        value: function (this: Uint8Array, source: Uint8Array, offset?: number) {
          if (this.buffer === instance.memory.buffer && source === OPTIONS[field]) {
            set.call(this, source.subarray(0, source.length / 2), offset);
            throw failure;
          }
          set.call(this, source, offset);
        },
      });

      expect(thrownBy(() => sign(OPTIONS))).toBe(failure);
      expectCleared();

      restore();
      expect(sameBytes(sign(OPTIONS), signature)).toBe(true);
      expect(interception.instances).toHaveLength(1);
    },
  );
});
