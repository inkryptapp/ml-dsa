import { describe, expect, test } from "vitest";

import { MEMORY_PAGES, STACK_SIZE, checkModule } from "../scripts/wasm/module.ts";
import { mldsaWasmBase64 } from "../src/generated/mldsa-wasm.ts";

describe("committed WebAssembly module", () => {
  test("passes the rebuild checks", () => {
    const bytes = Buffer.from(mldsaWasmBase64, "base64");

    expect(checkModule(bytes)).toMatchObject({ pages: MEMORY_PAGES, stackLow: 0 });
  });
});

// A minimal module with the private ABI's 13 exports and a chosen memory layout. The nine
// functions are empty; checkModule looks only at exports, globals, memory and data segments.
interface Synthetic {
  stackLow?: number;
  stackHigh?: number;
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
    ...Object.keys(globals).map((global, index) => [...name(global), 0x03, index]),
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
    ...section(6, vector(Object.values(globals).map((value) => [0x7f, 0x00, ...i32(value)]))),
    ...section(7, vector(exports)),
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

    expect(() => checkModule(module)).toThrow(/message slot ends at \d+, beyond memory/);
  });

  test("rejects an extra export such as a test hook", () => {
    expect(() => checkModule(syntheticModule({ extraExport: "test_hook" }))).toThrow(
      /function test_hook/,
    );
  });

  test("rejects workspace slots that overlap or are misaligned", () => {
    const slots = [
      { name: "seed", offset: 0, capacity: 32 },
      { name: "signature", offset: 24, capacity: 4_627 },
      { name: "message", offset: 4_640, capacity: 1_048_575 },
    ];

    expect(() => checkModule(syntheticModule(), slots)).toThrow(
      [
        "signature slot at offset 24 is not 16-byte aligned",
        "signature slot at offset 24 overlaps the seed slot ending at 32",
        "message slot at offset 4640 overlaps the signature slot ending at 4651",
      ].join("\n"),
    );
  });

  test("rejects a first slot that does not start the workspace", () => {
    const slots = [
      { name: "seed", offset: -32, capacity: 32 },
      { name: "message", offset: 16, capacity: 1_048_575 },
    ];

    expect(() => checkModule(syntheticModule(), slots)).toThrow(
      "seed slot at offset -32 does not start the workspace at offset 0",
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

  test("rejects a slot with a capacity that is not a positive integer", () => {
    const slots = [
      { name: "seed", offset: 0, capacity: 32 },
      { name: "message", offset: 32, capacity: -16 },
    ];

    expect(() => checkModule(syntheticModule(), slots)).toThrow(
      "message slot has offset 32 and capacity -16; both must be integers and the capacity positive",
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
