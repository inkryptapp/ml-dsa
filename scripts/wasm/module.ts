// Build pins and the checks every rebuilt module must pass. The values come
// from spec #21 (Implementation Decisions 4-6); docs/wasm-build.md records
// the evidence behind them.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const UPSTREAM_PATH = "vendor/mldsa-native";
export const UPSTREAM_COMMIT = "c9999d77599a9f0f0281ad745ad59a83f177b22c";
export const IMAGE =
  "ghcr.io/webassembly/wasi-sdk@sha256:2165dc2bd1b000d7dedd8b908ae929fb14227455ef637c070037bdf51c81804f";
export const PLATFORM = "linux/amd64";
// Substrings required in `clang --version`, `wasm-ld --version` and the SDK's VERSION file.
export const TOOL_VERSIONS = [
  "clang version 23.1.6-wasi-sdk",
  "LLD 23.1.6",
  "llvm-version: 23.1.6",
];
export const REFERENCE_PATH = "src/generated/mldsa-wasm.ts";

export const PAGE_BYTES = 65_536;
// Candidate size pending the final stack audit; see docs/wasm-build.md.
export const STACK_SIZE = 262_144;
export const MEMORY_PAGES = 21;

export interface WorkspaceSlot {
  readonly name: string;
  /** Bytes from the first 16-byte boundary at or above `__heap_base`. */
  readonly offset: number;
  readonly capacity: number;
}

/**
 * Disjoint fixed slots for the largest parameter set and the maximum message, in address
 * order (spec #21, Implementation Decision 5). The message slot ends 1,061,039 bytes after
 * the workspace start, including 28 bytes of inter-slot padding.
 */
export const WORKSPACE_SLOTS: readonly WorkspaceSlot[] = [
  { name: "seed", offset: 0, capacity: 32 },
  { name: "signing randomness", offset: 32, capacity: 32 },
  { name: "public key", offset: 64, capacity: 2_592 },
  { name: "expanded secret key", offset: 2_656, capacity: 4_896 },
  { name: "signature", offset: 7_552, capacity: 4_627 },
  { name: "domain separation prefix", offset: 12_192, capacity: 257 },
  { name: "message", offset: 12_464, capacity: 1_048_575 },
];

const EXPORTS = [
  ...["44", "65", "87"].flatMap((level) =>
    ["keypair_internal", "signature_internal", "verify_internal"].map(
      (fn) => `function mldsa${level}_${fn}`,
    ),
  ),
  "memory memory",
  "global __stack_low",
  "global __stack_high",
  "global __heap_base",
].sort();

export interface Layout {
  sha256: string;
  pages: number;
  stackLow: number;
  stackHigh: number;
  heapBase: number;
  workspaceStart: number;
  workspaceEnd: number;
}

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/**
 * Returns the memory range of each data segment. Throws for a module with more than one
 * defined memory, so every segment initializes the exported memory, and for a segment the
 * layout cannot place: passive, or with an offset other than a single `i32.const`. The module must
 * already validate, so the reader does not bounds-check.
 */
function dataSegments(bytes: Uint8Array): (readonly [start: number, end: number])[] {
  let at = 8;
  const leb = (signed: boolean): number => {
    let value = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = bytes[at++] ?? 0;
      value |= (byte & 0x7f) << shift;
      shift += 7;
    } while (byte & 0x80);
    return signed && shift < 32 && byte & 0x40 ? value | (-1 << shift) : value;
  };
  while (at < bytes.length) {
    const id = bytes[at++];
    const size = leb(false);
    if (id === 5) {
      const end = at + size;
      const memories = leb(false);
      if (memories !== 1) {
        throw new Error(`module defines ${memories} memories, expected only the exported memory`);
      }
      at = end;
      continue;
    }
    if (id !== 11) {
      at += size;
      continue;
    }
    return Array.from({ length: leb(false) }, (_, index) => {
      const flags = leb(false);
      if (flags === 2) {
        leb(false);
      }
      if ((flags !== 0 && flags !== 2) || bytes[at++] !== 0x41) {
        throw new Error(`data segment ${index} is passive or has a non-constant offset`);
      }
      const start = leb(true) >>> 0;
      if (bytes[at++] !== 0x0b) {
        throw new Error(`data segment ${index} has a non-constant offset`);
      }
      const length = leb(false);
      at += length;
      return [start, start + length] as const;
    });
  }
  return [];
}

/**
 * Instantiates the module without imports and checks its exports and memory layout: fixed
 * unshared memory, a 16-byte-aligned stack first from address 0, all static data between
 * `__stack_high` and `__heap_base`, then `slots` at full capacity within the fixed pages.
 * Every rebuild and the tests of the committed module run these checks.
 */
export function checkModule(
  bytes: Uint8Array<ArrayBuffer>,
  slots: readonly WorkspaceSlot[] = WORKSPACE_SLOTS,
): Layout {
  const problems: string[] = [];
  const check = (ok: boolean, message: string) => {
    if (!ok) {
      problems.push(message);
    }
  };

  if (!WebAssembly.validate(bytes)) {
    throw new Error("module does not validate");
  }
  const module = new WebAssembly.Module(bytes);
  const imports = WebAssembly.Module.imports(module);
  check(
    imports.length === 0,
    `module has imports: ${imports.map((i) => `${i.module}.${i.name}`).join(", ")}`,
  );
  const exports = WebAssembly.Module.exports(module)
    .map((e) => `${e.kind} ${e.name}`)
    .sort();
  check(
    exports.length === EXPORTS.length && exports.every((entry, index) => entry === EXPORTS[index]),
    `exports are [${exports.join(", ")}], expected [${EXPORTS.join(", ")}]`,
  );
  if (problems.length > 0) {
    throw new Error(problems.join("\n"));
  }

  const instance = new WebAssembly.Instance(module, {}).exports;
  const { memory } = instance;
  if (!(memory instanceof WebAssembly.Memory)) {
    throw new Error("memory export is not a memory");
  }
  const global = (name: string): number => {
    const exported = instance[name];
    const value: unknown = exported instanceof WebAssembly.Global ? exported.value : undefined;
    if (typeof value !== "number") {
      throw new Error(`${name} export is not a numeric global`);
    }
    return value;
  };
  const stackLow = global("__stack_low");
  const stackHigh = global("__stack_high");
  const heapBase = global("__heap_base");
  const memoryBytes = memory.buffer.byteLength;
  const last = slots.at(-1);
  if (last === undefined) {
    throw new Error("workspace has no slots");
  }
  slots.forEach((slot) => {
    if (
      !Number.isSafeInteger(slot.offset) ||
      !Number.isSafeInteger(slot.capacity) ||
      slot.capacity <= 0
    ) {
      throw new Error(
        `${slot.name} slot has offset ${slot.offset} and capacity ${slot.capacity}; both must be integers and the capacity positive`,
      );
    }
  });
  const workspaceStart = Math.ceil(heapBase / 16) * 16;
  const workspaceEnd = workspaceStart + last.offset + last.capacity;

  check(memory.buffer instanceof ArrayBuffer, "memory is shared");
  check(
    memoryBytes === MEMORY_PAGES * PAGE_BYTES,
    `memory is ${memoryBytes} bytes, expected ${MEMORY_PAGES} pages`,
  );
  let grew = true;
  try {
    memory.grow(1);
  } catch {
    grew = false;
  }
  check(!grew, "memory can grow");
  check(stackLow === 0, `__stack_low is ${stackLow}, not 0: the stack must come first`);
  check(stackHigh % 16 === 0, `__stack_high ${stackHigh} is not 16-byte aligned`);
  check(
    stackHigh - stackLow === STACK_SIZE,
    `stack is ${stackHigh - stackLow} bytes, expected ${STACK_SIZE}`,
  );
  check(stackHigh < heapBase, `__stack_high ${stackHigh} is not below __heap_base ${heapBase}`);
  dataSegments(bytes).forEach(([start, end], index) => {
    check(
      stackHigh <= start && end <= heapBase,
      `data segment ${index} at [${start}, ${end}) is outside [${stackHigh}, ${heapBase})`,
    );
  });
  slots.forEach((slot, index) => {
    check(
      slot.offset % 16 === 0,
      `${slot.name} slot at offset ${slot.offset} is not 16-byte aligned`,
    );
    const previous = slots[index - 1];
    if (previous === undefined) {
      check(
        slot.offset === 0,
        `${slot.name} slot at offset ${slot.offset} does not start the workspace at offset 0`,
      );
    } else {
      const previousEnd = previous.offset + previous.capacity;
      check(
        slot.offset >= previousEnd,
        `${slot.name} slot at offset ${slot.offset} overlaps the ${previous.name} slot ending at ${previousEnd}`,
      );
    }
  });
  check(
    workspaceEnd <= memoryBytes,
    `${last.name} slot ends at ${workspaceEnd}, beyond memory (${memoryBytes} bytes)`,
  );
  const pages = Math.ceil(workspaceEnd / PAGE_BYTES);
  check(
    pages === MEMORY_PAGES,
    `${last.name} slot ends at ${workspaceEnd}, which needs ${pages} pages, not ${MEMORY_PAGES}`,
  );
  if (problems.length > 0) {
    throw new Error(problems.join("\n"));
  }

  return {
    sha256: sha256(bytes),
    pages,
    stackLow,
    stackHigh,
    heapBase,
    workspaceStart,
    workspaceEnd,
  };
}

/**
 * Fails unless the reference file at `path` embeds exactly the rebuilt bytes, in exactly the
 * text that `build:wasm` would write. Reads the file and never writes it.
 */
export function verifyReference(rebuilt: Uint8Array, path: string): void {
  const text = readFileSync(path, "utf8");
  const encoded = /^export const mldsaWasmBase64 = "([A-Za-z0-9+/]*={0,2})";$/m.exec(text)?.[1];
  if (encoded === undefined) {
    throw new Error(`${path} has no mldsaWasmBase64 string; run npm run build:wasm`);
  }
  const reference = Buffer.from(encoded, "base64");
  const length = Math.min(rebuilt.length, reference.length);
  let offset = 0;
  while (offset < length && rebuilt[offset] === reference[offset]) {
    offset++;
  }
  if (offset < length || rebuilt.length !== reference.length) {
    throw new Error(
      `rebuilt module differs from ${path} at byte ${offset}: ` +
        `rebuilt ${rebuilt.length} bytes, SHA-256 ${sha256(rebuilt)}; ` +
        `reference ${reference.length} bytes, SHA-256 ${sha256(reference)}`,
    );
  }
  if (text !== renderReference(rebuilt)) {
    throw new Error(`${path} differs from the generated text; run npm run build:wasm`);
  }
}

/** Renders the committed TypeScript module for the given WebAssembly bytes. */
export function renderReference(bytes: Uint8Array): string {
  return [
    "// Generated by `npm run build:wasm` from vendor/mldsa-native. Do not edit.",
    "// Check with `npm run verify:wasm`; see docs/wasm-build.md.",
    `// SHA-256 of the decoded module: ${sha256(bytes)}`,
    `export const mldsaWasmBase64 = "${Buffer.from(bytes).toString("base64")}";`,
    "",
  ].join("\n");
}
