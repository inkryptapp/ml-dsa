import { runInNewContext } from "node:vm";

import { afterAll, afterEach, describe, expect, test } from "vitest";

import { PARAMETER_SETS } from "../inventory/model.ts";
import { EXPORT_NAMES, freshPackage } from "./load.ts";

// A spread copy would miss the non-enumerable constructors, so name each replaced member.
const original = { Module: WebAssembly.Module, Instance: WebAssembly.Instance };
afterEach(() => Object.assign(WebAssembly, original));
afterAll(() => {
  expect(WebAssembly.Module).toBe(original.Module);
  expect(WebAssembly.Instance).toBe(original.Instance);
});

/** Counts compilations and instantiations without changing them. */
function countWebAssembly(): { compiled: number; instantiated: number } {
  const counts = { compiled: 0, instantiated: 0 };
  Object.assign(WebAssembly, {
    Module: function Module(bytes: BufferSource) {
      counts.compiled += 1;
      return new original.Module(bytes);
    },
    Instance: function Instance(module: WebAssembly.Module, imports?: WebAssembly.Imports) {
      counts.instantiated += 1;
      return new original.Instance(module, imports);
    },
  });
  return counts;
}

function detachedView(length: number): Uint8Array {
  const view = new Uint8Array(length);
  structuredClone(view.buffer, { transfer: [view.buffer] });
  return view;
}

/** Inputs that are not a genuine Uint8Array over attached, fixed, non-shared storage. */
const WRONG_TYPE: readonly (readonly [string, () => unknown])[] = [
  ["undefined", () => undefined],
  ["null", () => null],
  ["a string", () => "0".repeat(32)],
  ["an array of numbers", () => Array.from({ length: 32 }, () => 1)],
  ["an ArrayBuffer", () => new ArrayBuffer(32)],
  ["a DataView", () => new DataView(new ArrayBuffer(32))],
  ["a Uint8ClampedArray", () => new Uint8ClampedArray(32)],
  ["an Int8Array", () => new Int8Array(32)],
  ["a Uint16Array", () => new Uint16Array(16)],
  [
    "an object that claims to be a Uint8Array",
    () => ({ [Symbol.toStringTag]: "Uint8Array", length: 32, byteLength: 32 }),
  ],
  [
    "a DataView that claims to be a Uint8Array",
    () =>
      Object.defineProperty(new DataView(new ArrayBuffer(32)), Symbol.toStringTag, {
        value: "Uint8Array",
      }),
  ],
  ["a detached view", () => detachedView(32)],
  ["an empty detached view", () => detachedView(0)],
  [
    "a fixed-length view over a resizable ArrayBuffer",
    () => new Uint8Array(new ArrayBuffer(32, { maxByteLength: 64 }), 0, 32),
  ],
  [
    "a length-tracking view over a resizable ArrayBuffer",
    () => new Uint8Array(new ArrayBuffer(32, { maxByteLength: 64 })),
  ],
  ["a view over a SharedArrayBuffer", () => new Uint8Array(new SharedArrayBuffer(32))],
  [
    "a view over a SharedArrayBuffer from another realm",
    () => runInNewContext("new Uint8Array(new SharedArrayBuffer(32))"),
  ],
  ["a Uint8ClampedArray from another realm", () => runInNewContext("new Uint8ClampedArray(32)")],
];

const WRONG_LENGTH: readonly (readonly [string, () => Uint8Array])[] = [
  ["empty", () => new Uint8Array(0)],
  ["31 bytes", () => new Uint8Array(31).fill(1)],
  ["33 bytes", () => new Uint8Array(33).fill(1)],
  ["a 31-byte slice of a longer buffer", () => new Uint8Array(64).fill(1).subarray(1, 32)],
  ["a 64-byte Buffer", () => Buffer.alloc(64, 1)],
];

describe.for(PARAMETER_SETS)("%s keygen validation", (name) => {
  test.for(WRONG_TYPE)("throws TypeError for %s before compiling WebAssembly", async ([, make]) => {
    const counts = countWebAssembly();
    const { keygen } = (await freshPackage())[EXPORT_NAMES[name]];

    // Reflect.apply passes inputs of the wrong type without a type assertion.
    expect(() => Reflect.apply(keygen, undefined, [make()])).toThrow(TypeError);
    expect(counts).toEqual({ compiled: 0, instantiated: 0 });
  });

  test.for(WRONG_LENGTH)(
    "throws RangeError for %s before compiling WebAssembly",
    async ([, make]) => {
      const counts = countWebAssembly();
      const { keygen } = (await freshPackage())[EXPORT_NAMES[name]];
      const seed = make();
      const before = seed.slice();

      expect(() => keygen(seed)).toThrow(RangeError);
      expect(seed).toEqual(before);
      expect(counts).toEqual({ compiled: 0, instantiated: 0 });
    },
  );
});
