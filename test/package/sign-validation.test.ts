import { describe, expect, test } from "vitest";

import { PARAMETER_SETS } from "../inventory/model.ts";
import { WRONG_TYPE } from "./inputs.ts";
import { EXPORT_NAMES, freshPackage } from "./load.ts";
import { blockWebAssembly, thrownBy } from "./private.ts";

// No test here may reach WebAssembly, so they can share one uninitialized package.
const installed = await freshPackage();

/** Valid options of every field, with nonzero bytes. */
function valid(): Record<"seed" | "message" | "randomness" | "context", Uint8Array> {
  return {
    seed: new Uint8Array(32).fill(1),
    message: new Uint8Array(3).fill(2),
    randomness: new Uint8Array(32).fill(3),
    context: new Uint8Array(4).fill(4),
  };
}

/** Valid options that inherit one field instead of owning it. */
function inherited(field: keyof ReturnType<typeof valid>): object {
  const { [field]: value, ...own } = valid();
  return Object.setPrototypeOf(own, { [field]: value });
}

/** Options objects of the wrong shape. */
const WRONG_OPTIONS: readonly (readonly [string, () => unknown])[] = [
  ["no options", () => undefined],
  ["null", () => null],
  ["a string", () => "options"],
  ["positional arguments", () => valid().seed],
  ["deterministic mode as randomness", () => ({ ...valid(), randomness: "deterministic" })],
  ["a null context", () => ({ ...valid(), context: null })],
  ["a misspelled context", () => ({ ...valid(), contxt: new Uint8Array(1) })],
  ["an unknown option that is undefined", () => ({ ...valid(), deterministic: undefined })],
  ["an inherited seed", () => inherited("seed")],
  ["an inherited message", () => inherited("message")],
  ["inherited randomness", () => inherited("randomness")],
  ["an inherited context", () => inherited("context")],
  [
    "an inherited context that is undefined",
    () => Object.setPrototypeOf(inherited("context"), { context: undefined }),
  ],
];

describe.for(PARAMETER_SETS)("%s sign validation", (name) => {
  /** Requires `sign` to throw this kind of error without compiling or instantiating anything. */
  function expectRejected(
    options: unknown,
    kind: typeof TypeError | typeof RangeError,
    what?: string,
  ): void {
    const { compiled, instances } = blockWebAssembly();
    const { sign } = installed[EXPORT_NAMES[name]];
    // Reflect.apply passes inputs of the wrong type without a type assertion.
    expect(() => Reflect.apply(sign, undefined, [options]), what).toThrow(kind);
    expect(compiled, what).toHaveLength(0);
    expect(instances, what).toHaveLength(0);
  }

  test.for(WRONG_TYPE)("throws TypeError for %s in any field", ([description, make]) => {
    for (const field of ["seed", "message", "randomness", "context"]) {
      if (field === "context" && description === "undefined") {
        continue;
      }
      expectRejected({ ...valid(), [field]: make() }, TypeError, field);
    }
  });

  test.for([
    ["seed", 0],
    ["seed", 31],
    ["seed", 33],
    ["randomness", 0],
    ["randomness", 31],
    ["randomness", 33],
    ["message", 1_048_576],
    ["context", 256],
  ] as const)("throws RangeError for a %s of %i bytes", ([field, length]) => {
    // The view is inside a larger buffer, and its own length property gives an accepted length.
    const view = new Uint8Array(length + 64).fill(5).subarray(32, 32 + length);
    Object.defineProperty(view, "length", { value: 32 });
    Object.defineProperty(view, "byteLength", { value: 32 });

    expectRejected({ ...valid(), [field]: view }, RangeError);
  });

  test("throws TypeError for all-zero randomness, even between nonzero bytes", () => {
    const storage = new Uint8Array(96).fill(0xff);
    const randomness = storage.subarray(32, 64).fill(0);

    expectRejected({ ...valid(), randomness }, TypeError);
    expectRejected({ ...valid(), seed: randomness, randomness }, TypeError);
  });

  test.for(WRONG_OPTIONS)("throws TypeError for %s", ([, make]) => {
    expectRejected(make(), TypeError);
  });

  test.for(["seed", "message", "randomness"] as const)("throws TypeError without %s", (field) => {
    const options: Partial<ReturnType<typeof valid>> = valid();
    delete options[field];

    expectRejected(options, TypeError);
  });

  test("rejects wrong types before wrong lengths, and both before all-zero randomness", () => {
    const short = new Uint8Array(31);
    const zero = new Uint8Array(32);

    expectRejected({ ...valid(), seed: short, context: null }, TypeError);
    expectRejected({ ...valid(), message: new Uint8Array(1_048_576), randomness: "" }, TypeError);
    expectRejected({ ...valid(), seed: short, randomness: zero }, RangeError);
    expectRejected(
      { ...valid(), message: new Uint8Array(1_048_576), randomness: zero },
      RangeError,
    );
    expectRejected({ ...valid(), context: new Uint8Array(256), randomness: zero }, RangeError);
  });

  test.for(["seed", "message", "randomness", "context"] as const)(
    "propagates an exception from the %s getter unchanged",
    (field) => {
      const { compiled } = blockWebAssembly();
      const { sign } = installed[EXPORT_NAMES[name]];
      const failure = new Error("thrown by a getter");
      const options = Object.defineProperty({ ...valid() }, field, {
        get: () => {
          throw failure;
        },
      });

      expect(thrownBy(() => sign(options))).toBe(failure);
      expect(compiled).toHaveLength(0);
    },
  );

  test("validates the views only after it has read every option", () => {
    const { seed, message, randomness } = valid();
    const options = {
      seed,
      message,
      randomness,
      get context() {
        structuredClone(seed.buffer, { transfer: [seed.buffer] });
        return new Uint8Array();
      },
    };

    expectRejected(options, TypeError);
  });
});
