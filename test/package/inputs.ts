import { runInNewContext } from "node:vm";

function detachedView(length: number): Uint8Array {
  const view = new Uint8Array(length);
  structuredClone(view.buffer, { transfer: [view.buffer] });
  return view;
}

/** Inputs that are not a genuine Uint8Array over attached, fixed, non-shared storage. */
export const WRONG_TYPE: readonly (readonly [string, () => unknown])[] = [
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
