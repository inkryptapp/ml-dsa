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
// At least twice the audited worst-case stack use; checkStack in stack.ts enforces the margin.
// MEMORY_PAGES is the smallest page count that holds the workspace of the actual link.
export const STACK_SIZE = 262_144;
export const MEMORY_PAGES = 21;

// The runtime and the build checks share one slot table.
export { type WorkspaceSlot, WORKSPACE_SLOTS } from "../../src/workspace.ts";
import { WORKSPACE_SLOTS } from "../../src/workspace.ts";

/** Workspace bytes through the message slot at full capacity, including padding. */
const WORKSPACE_BYTES = Math.max(...WORKSPACE_SLOTS.map((slot) => slot.offset + slot.capacity));

/** The nine exported functions, by parameter set. */
export const ENTRY_POINTS: readonly string[] = ["44", "65", "87"].flatMap((level) =>
  ["keypair_internal", "signature_internal", "verify_internal"].map((fn) => `mldsa${level}_${fn}`),
);

const EXPORTS = [
  ...ENTRY_POINTS.map((name) => `function ${name}`),
  "memory memory",
  "global __stack_low",
  "global __stack_high",
  "global __heap_base",
].sort();

export interface Layout {
  sha256: string;
  /** Function index of each exported function, by export name. */
  entryPoints: Record<string, number>;
  pages: number;
  stackLow: number;
  stackHigh: number;
  heapBase: number;
  workspaceStart: number;
  workspaceEnd: number;
}

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

interface Sections {
  /**
   * Initial value of global 0 when it is a mutable i32 with a constant initializer. wasm-ld
   * makes the stack pointer the first global.
   */
  stackPointer: number | undefined;
  hasStart: boolean;
  /** Function index of each exported function, by export name. */
  functionExports: Record<string, number>;
  /** Memory range of each data segment. */
  segments: (readonly [start: number, end: number])[];
}

/**
 * Reads the layout facts that the WebAssembly API does not expose. Throws for a module with
 * more than one defined memory, so every segment initializes the exported memory, and for a
 * segment the layout cannot place: passive, or with an offset other than a single `i32.const`.
 * The module must already validate, so the reader does not bounds-check.
 */
function readSections(bytes: Uint8Array): Sections {
  const sections: Sections = {
    stackPointer: undefined,
    hasStart: false,
    functionExports: {},
    segments: [],
  };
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
    if (id === 6) {
      const end = at + size;
      const mutableI32 = leb(false) > 0 && bytes[at++] === 0x7f && bytes[at++] === 0x01;
      if (mutableI32 && bytes[at++] === 0x41) {
        const value = leb(true);
        sections.stackPointer = bytes[at] === 0x0b ? value : undefined;
      }
      at = end;
      continue;
    }
    if (id === 7) {
      const end = at + size;
      for (let remaining = leb(false); remaining > 0; remaining--) {
        const nameBytes = leb(false);
        const name = Buffer.from(bytes.subarray(at, at + nameBytes)).toString("utf8");
        at += nameBytes;
        const kind = bytes[at++];
        const index = leb(false);
        if (kind === 0) {
          sections.functionExports[name] = index;
        }
      }
      at = end;
      continue;
    }
    if (id !== 11) {
      sections.hasStart ||= id === 8;
      at += size;
      continue;
    }
    sections.segments = Array.from({ length: leb(false) }, (_, index) => {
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
  return sections;
}

/**
 * Instantiates the module without imports and checks its exports and memory layout: fixed
 * unshared memory, a 16-byte-aligned stack first from address 0 with the stack pointer at its
 * top and no start function to move it, all static data between
 * `__stack_high` and `__heap_base`, then the workspace slots at full capacity within the fixed
 * pages. Every rebuild and the tests of the committed module run these checks.
 */
export function checkModule(bytes: Uint8Array<ArrayBuffer>): Layout {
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
  // Instantiation would run a start function, so reject one first.
  const { stackPointer, hasStart, functionExports, segments } = readSections(bytes);
  check(!hasStart, "module has a start function");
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
  const workspaceStart = Math.ceil(heapBase / 16) * 16;
  const workspaceEnd = workspaceStart + WORKSPACE_BYTES;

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
  check(
    stackPointer === stackHigh,
    `stack pointer starts at ${stackPointer}, not at __stack_high ${stackHigh}`,
  );
  segments.forEach(([start, end], index) => {
    check(
      stackHigh <= start && end <= heapBase,
      `data segment ${index} at [${start}, ${end}) is outside [${stackHigh}, ${heapBase})`,
    );
  });
  check(
    workspaceEnd <= memoryBytes,
    `workspace ends at ${workspaceEnd}, beyond memory (${memoryBytes} bytes)`,
  );
  const pages = Math.ceil(workspaceEnd / PAGE_BYTES);
  check(
    pages === MEMORY_PAGES,
    `workspace ends at ${workspaceEnd}, which needs ${pages} pages, not ${MEMORY_PAGES}`,
  );
  if (problems.length > 0) {
    throw new Error(problems.join("\n"));
  }

  return {
    sha256: sha256(bytes),
    entryPoints: functionExports,
    pages,
    stackLow,
    stackHigh,
    heapBase,
    workspaceStart,
    workspaceEnd,
  };
}

/** Locates and identifies the first difference between the rebuilt and another module, if any. */
function describeDifference(
  rebuilt: Uint8Array,
  other: Uint8Array,
  label: string,
): string | undefined {
  const length = Math.min(rebuilt.length, other.length);
  let offset = 0;
  while (offset < length && rebuilt[offset] === other[offset]) {
    offset++;
  }
  return offset === rebuilt.length && offset === other.length
    ? undefined
    : `byte ${offset}: rebuilt ${rebuilt.length} bytes, SHA-256 ${sha256(rebuilt)}; ` +
        `${label} ${other.length} bytes, SHA-256 ${sha256(other)}`;
}

/**
 * Fails unless the reference file at `path` embeds exactly the rebuilt bytes, in exactly the
 * text that `build:wasm` would write. Reads the file and never writes it.
 */
export function verifyReference(rebuilt: Uint8Array, path: string): void {
  const text = readFileSync(path, "utf8");
  const encoded = /^export const mldsaWasmBase64 = "([A-Za-z0-9+/]*={0,2})";$/m.exec(text)?.[1];
  if (encoded === undefined) {
    throw new Error(`${path} has no mldsaWasmBase64 string; run pnpm run build:wasm`);
  }
  const difference = describeDifference(rebuilt, Buffer.from(encoded, "base64"), "reference");
  if (difference !== undefined) {
    throw new Error(`rebuilt module differs from ${path} at ${difference}`);
  }
  if (text !== renderReference(rebuilt)) {
    throw new Error(`${path} differs from the generated text; run pnpm run build:wasm`);
  }
}

/**
 * Fails unless `code`, the `dist/index.js` of the package tarball at `path`, embeds exactly one
 * WebAssembly module and that module has the rebuilt bytes.
 */
export function verifyPackedModule(rebuilt: Uint8Array, code: string, path: string): void {
  // Every base64-encoded module starts with the encoded magic number "\0asm". Take the whole string
  // literal around it, so that extra bytes before the module are compared too.
  const modules = [...code.matchAll(/(["'`])([A-Za-z0-9+/]*AGFzb[A-Za-z0-9+/]*={0,2})\1/g)];
  const encoded = modules[0]?.[2];
  if (encoded === undefined || modules.length !== 1) {
    throw new Error(`${path} embeds ${modules.length} WebAssembly modules, expected 1`);
  }
  // atob decodes as the package does and throws for text that the package could not decode.
  const packed = Buffer.from(atob(encoded), "latin1");
  const difference = describeDifference(rebuilt, packed, "packed");
  if (difference !== undefined) {
    throw new Error(
      `rebuilt module differs from ${path} at ${difference}; run pnpm run build and pack again`,
    );
  }
}

/** Renders the committed TypeScript module for the given WebAssembly bytes. */
export function renderReference(bytes: Uint8Array): string {
  return [
    "// Generated by `pnpm run build:wasm` from vendor/mldsa-native. Do not edit.",
    "// Check with `pnpm run verify:wasm`; see docs/wasm-build.md.",
    `// SHA-256 of the decoded module: ${sha256(bytes)}`,
    `export const mldsaWasmBase64 = "${Buffer.from(bytes).toString("base64")}";`,
    "",
  ].join("\n");
}
