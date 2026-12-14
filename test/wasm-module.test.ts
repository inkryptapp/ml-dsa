import { assert, describe, expect, test } from "vitest";

import { mldsaWasmBase64 } from "../src/generated/mldsa-wasm.ts";

const PAGE = 65_536;
// Workspace for the largest parameter set and maximum message, including
// inter-slot padding (spec #21, Implementation Decisions 5).
const WORKSPACE_BYTES = 1_061_039;

const bytes = Buffer.from(mldsaWasmBase64, "base64");
const module = new WebAssembly.Module(bytes);
const instantiate = () => new WebAssembly.Instance(module, {}).exports;
const memoryOf = (exports: WebAssembly.Exports) => {
  const { memory } = exports;
  assert(memory instanceof WebAssembly.Memory, "memory export is not a memory");
  return memory;
};

describe("committed WebAssembly module", () => {
  test("validates and needs no imports", () => {
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(WebAssembly.Module.imports(module)).toEqual([]);
  });

  test("exports exactly the private ABI", () => {
    const exports = WebAssembly.Module.exports(module);
    const fn = (name: string) => ({ name, kind: "function" });
    const global = (name: string) => ({ name, kind: "global" });
    expect(exports.sort((a, b) => a.name.localeCompare(b.name))).toEqual(
      [
        fn("mldsa44_keypair_internal"),
        fn("mldsa44_signature_internal"),
        fn("mldsa44_verify_internal"),
        fn("mldsa65_keypair_internal"),
        fn("mldsa65_signature_internal"),
        fn("mldsa65_verify_internal"),
        fn("mldsa87_keypair_internal"),
        fn("mldsa87_signature_internal"),
        fn("mldsa87_verify_internal"),
        { name: "memory", kind: "memory" },
        global("__stack_low"),
        global("__stack_high"),
        global("__heap_base"),
      ].sort((a, b) => a.name.localeCompare(b.name)),
    );
  });

  test("has fixed, unshared memory of 21 pages", () => {
    const memory = memoryOf(instantiate());
    expect(memory.buffer).toBeInstanceOf(ArrayBuffer);
    expect(memory.buffer.byteLength).toBe(21 * PAGE);
    expect(() => memory.grow(1)).toThrow(RangeError);
    expect(memory.buffer.byteLength).toBe(21 * PAGE);
  });

  test("places a 256 KiB stack first, then static data, then the workspace", () => {
    const exports = instantiate();
    const value = (name: string) => {
      const exported = exports[name];
      const global: unknown = exported instanceof WebAssembly.Global ? exported.value : undefined;
      assert(typeof global === "number", `${name} export is not a numeric global`);
      return global;
    };
    const stackLow = value("__stack_low");
    const stackHigh = value("__stack_high");
    const heapBase = value("__heap_base");
    const memoryBytes = memoryOf(exports).buffer.byteLength;

    expect(stackLow % 16).toBe(0);
    expect(stackHigh - stackLow).toBe(262_144);
    expect(heapBase).toBeGreaterThan(stackHigh);

    const workspaceStart = Math.ceil(heapBase / 16) * 16;
    const workspaceEnd = workspaceStart + WORKSPACE_BYTES;
    expect(workspaceEnd).toBeLessThanOrEqual(memoryBytes);
    // The page count is the smallest that holds the workspace.
    expect(memoryBytes / PAGE).toBe(Math.ceil(workspaceEnd / PAGE));
  });
});
