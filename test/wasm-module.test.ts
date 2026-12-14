import { describe, expect, test, vi } from "vitest";

import {
  ENTRY_POINTS,
  MEMORY_PAGES,
  STACK_SIZE,
  WORKSPACE_SLOTS,
  checkModule,
} from "../scripts/wasm/module.ts";
import { mldsaWasmBase64 } from "../src/generated/mldsa-wasm.ts";

describe("committed WebAssembly module", () => {
  test("passes the rebuild checks", () => {
    const bytes = Buffer.from(mldsaWasmBase64, "base64");

    expect(checkModule(bytes)).toMatchObject({ pages: MEMORY_PAGES, stackLow: 0 });
  });
});

describe("WORKSPACE_SLOTS", () => {
  test("starts the workspace with the first slot", () => {
    expect(WORKSPACE_SLOTS[0]?.offset).toBe(0);
  });

  test("aligns every slot to 16 bytes", () => {
    expect(WORKSPACE_SLOTS.filter((slot) => slot.offset % 16 !== 0)).toEqual([]);
  });

  test("gives every slot a positive integer capacity", () => {
    expect(
      WORKSPACE_SLOTS.filter((slot) => !Number.isSafeInteger(slot.capacity) || slot.capacity <= 0),
    ).toEqual([]);
  });

  test("keeps slots disjoint in address order", () => {
    const overlaps = WORKSPACE_SLOTS.slice(1).filter((slot, index) => {
      const previous = WORKSPACE_SLOTS[index];
      return previous === undefined || slot.offset < previous.offset + previous.capacity;
    });

    expect(overlaps).toEqual([]);
  });

  test("ends the message slot 1,061,039 bytes after the workspace start", () => {
    const message = WORKSPACE_SLOTS.at(-1);

    expect(message).toMatchObject({ name: "message" });
    expect(message && message.offset + message.capacity).toBe(1_061_039);
  });
});

// A minimal module with the private ABI's 13 exports and a chosen memory layout. The nine
// functions are empty; checkModule looks only at exports, globals, memory and data segments.
interface Synthetic {
  stackLow?: number;
  stackHigh?: number;
  /** Initial value of global 0, the stack pointer. */
  stackPointer?: number;
  /** Makes global 0 immutable, so the module has no stack pointer there. */
  constantStackPointer?: boolean;
  /** Adds a start section that names the first function. */
  start?: boolean;
  heapBase?: number;
  segments?: readonly { offset: number; length: number; memory?: number }[];
  memories?: number;
  /** Encodes the memory count in two LEB128 bytes, which WebAssembly permits. */
  paddedMemoryCount?: boolean;
  pages?: number;
  maxPages?: number;
  extraExport?: string;
  /** Replaces the nine function export names. */
  functionNames?: readonly string[];
}

const MAGIC_AND_VERSION = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
const STATIC_BYTES = 1_216;
const HEAP_BASE = STACK_SIZE + 1_232;

function syntheticModule({
  stackLow = 0,
  stackHigh = STACK_SIZE,
  stackPointer = stackHigh,
  constantStackPointer = false,
  start = false,
  heapBase = HEAP_BASE,
  segments = [{ offset: STACK_SIZE, length: STATIC_BYTES }],
  memories = 1,
  paddedMemoryCount = false,
  pages = MEMORY_PAGES,
  maxPages = pages,
  extraExport,
  functionNames,
}: Synthetic = {}): Uint8Array<ArrayBuffer> {
  const uleb = (value: number): number[] => {
    const out: number[] = [];
    do {
      const byte = value & 0x7f;
      value >>>= 7;
      out.push(value === 0 ? byte : byte | 0x80);
    } while (value !== 0);
    return out;
  };
  const sleb = (value: number): number[] => {
    const out: number[] = [];
    for (;;) {
      const byte = value & 0x7f;
      value >>= 7;
      const done = (value === 0 && (byte & 0x40) === 0) || (value === -1 && (byte & 0x40) !== 0);
      out.push(done ? byte : byte | 0x80);
      if (done) {
        return out;
      }
    }
  };
  const name = (text: string) => [...uleb(text.length), ...Buffer.from(text)];
  const vector = (items: number[][]) => [...uleb(items.length), ...items.flat()];
  const section = (id: number, content: number[]) => [id, ...uleb(content.length), ...content];
  const i32 = (value: number) => [0x41, ...sleb(value), 0x0b];

  const functions =
    functionNames ??
    ["44", "65", "87"].flatMap((level) =>
      ["keypair_internal", "signature_internal", "verify_internal"].map(
        (fn) => `mldsa${level}_${fn}`,
      ),
    );
  const globals = { __stack_low: stackLow, __stack_high: stackHigh, __heap_base: heapBase };
  const exports = [
    ...functions.map((fn, index) => [...name(fn), 0x00, index]),
    [...name("memory"), 0x02, 0],
    ...Object.keys(globals).map((global, index) => [...name(global), 0x03, index + 1]),
    ...(extraExport === undefined ? [] : [[...name(extraExport), 0x00, 0]]),
  ];
  return Uint8Array.from([
    ...MAGIC_AND_VERSION,
    ...section(1, vector([[0x60, 0, 0]])),
    ...section(3, vector(functions.map(() => [0]))),
    ...section(5, [
      ...(paddedMemoryCount ? [0x80 | memories, 0x00] : uleb(memories)),
      ...Array.from({ length: memories }, () => [0x01, ...uleb(pages), ...uleb(maxPages)]).flat(),
    ]),
    ...section(
      6,
      vector([
        [0x7f, constantStackPointer ? 0x00 : 0x01, ...i32(stackPointer)],
        ...Object.values(globals).map((value) => [0x7f, 0x00, ...i32(value)]),
      ]),
    ),
    ...section(7, vector(exports)),
    ...(start ? section(8, [0]) : []),
    ...section(10, vector(functions.map(() => [2, 0x00, 0x0b]))),
    ...section(
      11,
      vector(
        segments.map(({ offset, length, memory }) => [
          ...(memory === undefined ? [0x00] : [0x02, ...uleb(memory)]),
          ...i32(offset),
          ...uleb(length),
          ...Array<number>(length).fill(0xa5),
        ]),
      ),
    ),
  ]);
}

describe("checkModule", () => {
  test("accepts a module with the production layout", () => {
    expect(checkModule(syntheticModule())).toMatchObject({
      pages: MEMORY_PAGES,
      stackLow: 0,
      stackHigh: STACK_SIZE,
      heapBase: HEAP_BASE,
    });
  });

  test("reports the function index of each exported entry point", () => {
    const functionNames = [...ENTRY_POINTS].reverse();

    expect(checkModule(syntheticModule({ functionNames })).entryPoints).toEqual(
      Object.fromEntries(functionNames.map((name, index) => [name, index])),
    );
  });

  test("rejects a stack placed after static data", () => {
    const stackLow = 1_232;
    const module = syntheticModule({
      stackLow,
      stackHigh: stackLow + STACK_SIZE,
      heapBase: stackLow + STACK_SIZE,
      segments: [{ offset: 0, length: STATIC_BYTES }],
    });

    expect(() => checkModule(module)).toThrow(/__stack_low is 1232, not 0/);
  });

  test("rejects static data that overlaps the stack", () => {
    const module = syntheticModule({ segments: [{ offset: STACK_SIZE - 16, length: 32 }] });

    expect(() => checkModule(module)).toThrow(
      `data segment 0 at [${STACK_SIZE - 16}, ${STACK_SIZE + 16}) is outside [${STACK_SIZE}, ${HEAP_BASE})`,
    );
  });

  test("rejects static data that runs past __heap_base", () => {
    const module = syntheticModule({ segments: [{ offset: STACK_SIZE, length: 1_248 }] });

    expect(() => checkModule(module)).toThrow(
      `data segment 0 at [${STACK_SIZE}, ${STACK_SIZE + 1_248}) is outside [${STACK_SIZE}, ${HEAP_BASE})`,
    );
  });

  test("rejects a static region that does not end above the stack", () => {
    const module = syntheticModule({ heapBase: STACK_SIZE, segments: [] });

    expect(() => checkModule(module)).toThrow(
      `__stack_high ${STACK_SIZE} is not below __heap_base ${STACK_SIZE}`,
    );
  });

  test("rejects a stack pointer that does not start at __stack_high", () => {
    const module = syntheticModule({ stackPointer: STACK_SIZE - 16 });

    expect(() => checkModule(module)).toThrow(
      `stack pointer starts at ${STACK_SIZE - 16}, not at __stack_high ${STACK_SIZE}`,
    );
  });

  test("rejects a module whose first global is not a mutable stack pointer", () => {
    expect(() => checkModule(syntheticModule({ constantStackPointer: true }))).toThrow(
      `stack pointer starts at undefined, not at __stack_high ${STACK_SIZE}`,
    );
  });

  test("rejects a start function without running it", () => {
    const instantiate = vi.spyOn(WebAssembly, "Instance");
    try {
      expect(() => checkModule(syntheticModule({ start: true }))).toThrow(
        "module has a start function",
      );
      expect(instantiate).not.toHaveBeenCalled();
    } finally {
      instantiate.mockRestore();
    }
  });

  test("rejects a stack whose top is not 16-byte aligned", () => {
    const module = syntheticModule({ stackHigh: STACK_SIZE + 8, heapBase: HEAP_BASE + 16 });

    expect(() => checkModule(module)).toThrow(
      `__stack_high ${STACK_SIZE + 8} is not 16-byte aligned`,
    );
  });

  test("rejects memory that can grow", () => {
    expect(() => checkModule(syntheticModule({ maxPages: MEMORY_PAGES + 1 }))).toThrow(
      "memory can grow",
    );
  });

  test("rejects memory with a page count other than MEMORY_PAGES", () => {
    expect(() => checkModule(syntheticModule({ pages: MEMORY_PAGES + 1 }))).toThrow(
      `expected ${MEMORY_PAGES} pages`,
    );
  });

  test("rejects a workspace that does not fit in memory", () => {
    const module = syntheticModule({ heapBase: MEMORY_PAGES * 65_536, segments: [] });

    expect(() => checkModule(module)).toThrow(/workspace ends at \d+, beyond memory/);
  });

  test("rejects an extra export such as a test hook", () => {
    expect(() => checkModule(syntheticModule({ extraExport: "test_hook" }))).toThrow(
      /function test_hook/,
    );
  });

  test("rejects a data segment that targets a second memory", () => {
    const module = syntheticModule({
      memories: 2,
      segments: [{ offset: STACK_SIZE, length: STATIC_BYTES, memory: 1 }],
    });

    expect(() => checkModule(module)).toThrow(
      "module defines 2 memories, expected only the exported memory",
    );
  });

  test("reads the layout after a memory count in non-minimal LEB128", () => {
    const module = syntheticModule({
      paddedMemoryCount: true,
      segments: [{ offset: STACK_SIZE - 16, length: 32 }],
    });

    expect(() => checkModule(module)).toThrow(
      `data segment 0 at [${STACK_SIZE - 16}, ${STACK_SIZE + 16}) is outside [${STACK_SIZE}, ${HEAP_BASE})`,
    );
  });

  test("rejects an export name that only matches the ABI when joined", () => {
    const functionNames = [
      "mldsa44_keypair_internal,function mldsa44_signature_internal",
      "mldsa44_verify_internal",
      ...["65", "87"].flatMap((level) =>
        ["keypair_internal", "signature_internal", "verify_internal"].map(
          (fn) => `mldsa${level}_${fn}`,
        ),
      ),
    ];

    expect(() => checkModule(syntheticModule({ functionNames }))).toThrow(/^exports are \[/);
  });
});
