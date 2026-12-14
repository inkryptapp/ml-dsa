// Build pins and the checks every rebuilt module must pass. The values come
// from spec #21 (Implementation Decisions 4-6); docs/wasm-build.md records
// the evidence behind them.
import { createHash } from "node:crypto";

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
// Fixed slots for the largest parameter set and the maximum message,
// including 28 bytes of inter-slot padding.
export const WORKSPACE_BYTES = 1_061_039;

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

/** Instantiates the module without imports and checks its exports and memory layout. */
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
    exports.join() === EXPORTS.join(),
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
  check(stackLow % 16 === 0, `__stack_low ${stackLow} is not 16-byte aligned`);
  check(
    stackHigh - stackLow === STACK_SIZE,
    `stack is ${stackHigh - stackLow} bytes, expected ${STACK_SIZE}`,
  );
  check(stackHigh <= heapBase, `__stack_high ${stackHigh} is above __heap_base ${heapBase}`);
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
    pages,
    stackLow,
    stackHigh,
    heapBase,
    workspaceStart,
    workspaceEnd,
  };
}

/** Fails unless the rebuilt module and the committed reference are byte-identical. */
export function assertSameBytes(rebuilt: Uint8Array, reference: Uint8Array): void {
  const length = Math.min(rebuilt.length, reference.length);
  let offset = 0;
  while (offset < length && rebuilt[offset] === reference[offset]) {
    offset++;
  }
  if (offset === length && rebuilt.length === reference.length) {
    return;
  }
  throw new Error(
    `rebuilt module differs from ${REFERENCE_PATH} at byte ${offset}: ` +
      `rebuilt ${rebuilt.length} bytes, SHA-256 ${sha256(rebuilt)}; ` +
      `reference ${reference.length} bytes, SHA-256 ${sha256(reference)}`,
  );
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
