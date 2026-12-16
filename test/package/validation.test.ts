import { describe, expect, test } from "vitest";

import { PARAMETER_SETS } from "../inventory/model.ts";
import { WRONG_TYPE } from "./inputs.ts";
import { EXPORT_NAMES, freshPackage } from "./load.ts";
import { blockWebAssembly } from "./private.ts";

// No test here may reach WebAssembly, so they can share one uninitialized package.
const installed = await freshPackage();

const WRONG_LENGTH: readonly (readonly [string, () => Uint8Array])[] = [
  ["empty", () => new Uint8Array(0)],
  ["31 bytes", () => new Uint8Array(31).fill(1)],
  ["33 bytes", () => new Uint8Array(33).fill(1)],
  ["a 31-byte slice of a longer buffer", () => new Uint8Array(64).fill(1).subarray(1, 32)],
  ["a 64-byte Buffer", () => Buffer.alloc(64, 1)],
  [
    "a 33-byte view that claims 32 bytes",
    () => Object.defineProperty(new Uint8Array(33).fill(1), "byteLength", { value: 32 }),
  ],
];

describe.for(PARAMETER_SETS)("%s keygen validation", (name) => {
  test.for(WRONG_TYPE)("throws TypeError for %s before compiling WebAssembly", ([, make]) => {
    const { compiled, instances } = blockWebAssembly();
    const { keygen } = installed[EXPORT_NAMES[name]];

    // Reflect.apply passes inputs of the wrong type without a type assertion.
    expect(() => Reflect.apply(keygen, undefined, [make()])).toThrow(TypeError);
    expect(compiled).toHaveLength(0);
    expect(instances).toHaveLength(0);
  });

  test.for(WRONG_LENGTH)("throws RangeError for %s before compiling WebAssembly", ([, make]) => {
    const { compiled, instances } = blockWebAssembly();
    const { keygen } = installed[EXPORT_NAMES[name]];
    const seed = make();
    const before = seed.slice();

    expect(() => keygen(seed)).toThrow(RangeError);
    expect(seed).toEqual(before);
    expect(compiled).toHaveLength(0);
    expect(instances).toHaveLength(0);
  });
});
