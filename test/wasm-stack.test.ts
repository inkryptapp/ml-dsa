import { describe, expect, test } from "vitest";

import { ENTRY_POINTS, STACK_SIZE, sha256 } from "../scripts/wasm/module.ts";
import { AUDITED_SHA256, STACK_BOUNDS, analyzeStack, checkStack } from "../scripts/wasm/stack.ts";
import { mldsaWasmBase64 } from "../src/generated/mldsa-wasm.ts";

/** Renders functions in the layout of `llvm-objdump -d --no-show-raw-insn` for a linked module. */
function disassembly(functions: Record<string, readonly string[]>): string {
  const lines = [
    "",
    "mldsa.wasm:\tfile format wasm",
    "",
    "Disassembly of section CODE:",
    "",
    "00000223 <CODE>:",
    `        # ${Object.keys(functions).length} functions in section.`,
  ];
  let address = 0x224;
  for (const [name, instructions] of Object.entries(functions)) {
    lines.push(
      "",
      `${address.toString(16).padStart(8, "0")} <${name}>:`,
      "        .local i32, i32",
    );
    for (const instruction of instructions) {
      address += 2;
      lines.push(`${address.toString(16).padStart(8)}:      \t${instruction.replace(" ", "\t")}`);
    }
    address += 2;
    lines.push(`${address.toString(16).padStart(8)}:      \tend`);
  }
  return `${lines.join("\n")}\n`;
}

/** A prologue that moves the stack pointer down by `size` bytes, and the matching epilogue. */
const frame = (size: number, body: readonly string[] = []) => [
  "global.get 0",
  `i32.const ${size}`,
  "i32.sub",
  "local.tee 1",
  "global.set 0",
  ...body,
  "local.get 1",
  `i32.const ${size}`,
  "i32.add",
  "global.set 0",
];

/** The prologue LLVM emits for over-aligned locals: it saves the stack pointer and realigns. */
const alignedFrame = (size: number, align: number, body: readonly string[] = []) => [
  "global.get 0",
  "local.tee 0",
  "local.set 1",
  "local.get 0",
  `i32.const ${size}`,
  "i32.sub",
  `i32.const -${align}`,
  "i32.and",
  "local.tee 0",
  "global.set 0",
  ...body,
  "local.get 1",
  "global.set 0",
];

describe("analyzeStack", () => {
  test("adds the frames along the deepest call path of an entry point", () => {
    const text = disassembly({
      leaf: ["local.get 0", "drop"],
      small: frame(32, ["call 0"]),
      deep: frame(16),
      middle: frame(48, ["call 2"]),
      entry: frame(64, ["call 1", "call 3", "call 0"]),
    });

    expect(analyzeStack(text, 65_536, { entry: 4 }).entries).toEqual([
      {
        entry: "entry",
        peak: 128,
        path: [
          { name: "entry", bytes: 64, padding: 0 },
          { name: "middle", bytes: 48, padding: 0 },
          { name: "deep", bytes: 16, padding: 0 },
        ],
      },
    ]);
  });

  test("counts the padding of a realigned frame from the stack pointer it is entered with", () => {
    const text = disassembly({
      aligned: alignedFrame(64, 32),
      entry: frame(48, ["call 0"]),
    });

    expect(analyzeStack(text, 65_536, { aligned: 0, entry: 1 }).entries).toEqual([
      { entry: "aligned", peak: 64, path: [{ name: "aligned", bytes: 64, padding: 0 }] },
      {
        entry: "entry",
        peak: 128,
        path: [
          { name: "entry", bytes: 48, padding: 0 },
          { name: "aligned", bytes: 80, padding: 16 },
        ],
      },
    ]);
  });

  test("counts a leaf frame that stays below an unmoved stack pointer", () => {
    const text = disassembly({
      leaf: ["global.get 0", "i32.const 32", "i32.sub", "local.set 1"],
      entry: frame(64, ["call 0"]),
    });

    expect(analyzeStack(text, 65_536, { entry: 1 }).entries).toEqual([
      {
        entry: "entry",
        peak: 96,
        path: [
          { name: "entry", bytes: 64, padding: 0 },
          { name: "leaf", bytes: 32, padding: 0 },
        ],
      },
    ]);
  });

  test("accepts a return after the stack pointer is restored", () => {
    const text = disassembly({
      entry: [...frame(64, ["block", "local.get 0", "br_if 0", "end"]), "local.get 0", "return"],
    });

    expect(analyzeStack(text, 65_536, { entry: 0 }).entries).toMatchObject([{ peak: 64 }]);
  });

  test("lists every function that has a frame, reachable or not", () => {
    const text = disassembly({
      leaf: ["global.get 0", "i32.const 32", "i32.sub", "local.set 1"],
      plain: ["local.get 0", "drop"],
      unreachable: alignedFrame(1088, 32),
      entry: frame(64, ["call 1"]),
    });

    expect(analyzeStack(text, 65_536, { entry: 3 })).toMatchObject({
      functions: 4,
      frames: [
        { name: "leaf", size: 32, align: 1, movesStackPointer: false },
        { name: "unreachable", size: 1088, align: 32, movesStackPointer: true },
        { name: "entry", size: 64, align: 1, movesStackPointer: true },
      ],
    });
  });

  test.each([
    [
      "a call from a frame below an unmoved stack pointer",
      {
        leaf: [],
        entry: ["global.get 0", "i32.const 32", "i32.sub", "local.set 1", "call 0"],
      },
      "entry: calls with a frame below the stack pointer",
    ],
    [
      "a second stack allocation",
      {
        entry: frame(64, ["global.get 0", "local.get 0", "i32.sub", "local.tee 2", "global.set 0"]),
      },
      "entry: reads the stack pointer 2 times",
    ],
    [
      "a stack pointer write that restores neither the saved pointer nor the frame",
      {
        entry: frame(64, ["local.get 1", "i32.const 32", "i32.add", "global.set 0"]),
      },
      "entry: unrecognized stack pointer write",
    ],
    [
      "a restore from a local that is assigned again",
      {
        entry: alignedFrame(64, 32, ["local.get 0", "local.set 1"]),
      },
      "entry: unrecognized stack pointer write",
    ],
    [
      "a return before the stack pointer is restored",
      { entry: frame(64, ["block", "local.get 0", "br_if 0", "return", "end"]) },
      "entry: may return without restoring the stack pointer",
    ],
    [
      "a branch out of the function before the stack pointer is restored",
      { entry: frame(64, ["block", "local.get 0", "br_if 1", "end"]) },
      "entry: may return without restoring the stack pointer",
    ],
    [
      "a stack pointer restore that a branch can skip",
      {
        entry: [
          "global.get 0",
          "i32.const 64",
          "i32.sub",
          "local.tee 1",
          "global.set 0",
          "block",
          "local.get 0",
          "br_if 0",
          "local.get 1",
          "i32.const 64",
          "i32.add",
          "global.set 0",
          "end",
        ],
      },
      "entry: may return without restoring the stack pointer",
    ],
    [
      "a frame that is never released",
      { entry: ["global.get 0", "i32.const 64", "i32.sub", "local.tee 1", "global.set 0"] },
      "entry: may return without restoring the stack pointer",
    ],
    [
      "an instruction that llvm-objdump could not decode",
      { entry: frame(64, ["<unknown>"]) },
      "entry: undecoded instruction <unknown>",
    ],
    [
      "a throw, which could leave a frame allocated",
      { thrower: frame(64, ["throw 0"]), entry: ["call 0"] },
      "thrower: unsupported throw 0",
    ],
    [
      "an exception handler",
      { entry: ["try_table", "call 0", "end"] },
      "entry: unsupported try_table",
    ],
    [
      "a read of another global",
      { entry: frame(64, ["global.get 1", "drop"]) },
      "entry: unsupported global.get 1",
    ],
    [
      "a frame that does not start the function",
      { entry: ["local.get 0", "drop", ...frame(64)] },
      "entry: unrecognized stack frame",
    ],
    [
      "an indirect call",
      { entry: frame(64, ["local.get 0", "call_indirect 0"]) },
      "entry: unsupported call_indirect 0",
    ],
    ["a tail call", { leaf: [], entry: ["return_call 0"] }, "entry: unsupported return_call 0"],
    [
      "recursion",
      { first: ["call 1"], entry: frame(64, ["call 0"]) },
      "recursive call path: entry, first, entry",
    ],
    ["a call outside the module", { entry: ["call 7"] }, "entry: call to unknown function 7"],
  ])("rejects %s", (_, functions, message) => {
    const entry = Object.keys(functions).indexOf("entry");

    expect(() => analyzeStack(disassembly(functions), 65_536, { entry })).toThrow(message);
  });

  test("rejects a function whose listing does not end with its end instruction", () => {
    const text = disassembly({ entry: frame(64), other: [] }).replace(/\n.*\tend\n$/, "\n");

    expect(() => analyzeStack(text, 65_536, { entry: 0 })).toThrow(
      "other: listing does not end with the end instruction",
    );
  });

  test("rejects a line in a function that is not an instruction", () => {
    const text = disassembly({ entry: frame(64) }).replace(
      "\tglobal.get\t0",
      "\tglobal.get\t0\n        ...",
    );

    expect(() => analyzeStack(text, 65_536, { entry: 0 })).toThrow(
      "entry: unrecognized disassembly line: ...",
    );
  });

  test("starts at the exported function index when two functions share the name", () => {
    const text = disassembly({ entry: frame(16), helper: frame(64) }).replace(
      "<helper>",
      "<entry>",
    );

    expect(analyzeStack(text, 65_536, { entry: 1 }).entries).toMatchObject([{ peak: 64 }]);
  });

  test("rejects an export whose function the listing names differently", () => {
    const text = disassembly({ entry: frame(16), helper: frame(64) });

    expect(() => analyzeStack(text, 65_536, { entry: 1 })).toThrow(
      "entry: export is function 1, which the listing names helper",
    );
  });

  test("rejects an export whose function is not in the listing", () => {
    expect(() => analyzeStack(disassembly({ entry: [] }), 65_536, { entry: 1 })).toThrow(
      "entry: export is function 1, which the listing names undefined",
    );
  });

  test("rejects a listing that does not hold the declared number of functions", () => {
    const text = disassembly({ entry: [] }).replace("# 1 functions", "# 2 functions");

    expect(() => analyzeStack(text, 65_536, { entry: 0 })).toThrow(
      "disassembly declares 2 functions but lists 1",
    );
  });
});

describe("checkStack", () => {
  const audited = Object.entries(STACK_BOUNDS).map(([entry, peak]) => ({ entry, peak, path: [] }));

  test("accepts the audited bounds under the reserved stack", () => {
    expect(() => checkStack(audited, STACK_SIZE)).not.toThrow();
  });

  test("accepts a stack of exactly twice the peak", () => {
    expect(() => checkStack(audited, 222_208)).not.toThrow();
  });

  test("rejects a stack below twice the peak", () => {
    expect(() => checkStack(audited, 222_192)).toThrow(
      "stack of 222192 bytes is less than twice the 111104-byte peak",
    );
  });

  test("rejects a stack size that is not 16-byte aligned", () => {
    expect(() => checkStack(audited, 262_152)).toThrow(
      "stack of 262152 bytes is not 16-byte aligned",
    );
  });

  test("rejects a bound that differs from the audit record", () => {
    const changed = audited.map((entry) =>
      entry.entry === "mldsa44_verify_internal" ? { ...entry, peak: 28_976 } : entry,
    );

    expect(() => checkStack(changed, STACK_SIZE)).toThrow(
      "mldsa44_verify_internal: bound is 28976 bytes, audit record has 28960",
    );
  });

  test("rejects an entry point without a bound", () => {
    expect(() => checkStack(audited.slice(1), STACK_SIZE)).toThrow(
      "mldsa44_keypair_internal: bound is undefined bytes, audit record has 27232",
    );
  });

  test("rejects an entry point outside the audit record", () => {
    const extra = [...audited, { entry: "mldsa44_sign", peak: 64, path: [] }];

    expect(() => checkStack(extra, STACK_SIZE)).toThrow(
      "mldsa44_sign: bound is 64 bytes, audit record has undefined",
    );
  });
});

describe("audit record", () => {
  test("has a bound for each of the nine entry points", () => {
    expect(Object.keys(STACK_BOUNDS)).toEqual(ENTRY_POINTS);
    expect(ENTRY_POINTS).toHaveLength(9);
  });

  test("names the committed module by its SHA-256", () => {
    expect(sha256(Buffer.from(mldsaWasmBase64, "base64"))).toBe(AUDITED_SHA256);
  });
});
