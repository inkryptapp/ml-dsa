// The private WebAssembly instance and its fixed workspace (spec #21, Implementation
// Decisions 3-5). Every layout fact comes from the instantiated module and is checked with
// exact integer arithmetic before any input is copied or any address is passed to C.
import { mldsaWasmBase64 } from "./generated/mldsa-wasm.ts";
import { WORKSPACE_SLOTS, workspaceSlot } from "./workspace.ts";

export type Level = "44" | "65" | "87";
type Export = (...args: number[]) => unknown;

interface Instance {
  /** The whole linear memory. It never grows, so the view stays attached. */
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly stackLow: number;
  readonly stackHigh: number;
  readonly heapBase: number;
  /** Address of the first workspace slot; every slot address is this plus its offset. */
  readonly workspaceStart: number;
  readonly keypair: Readonly<Record<Level, Export>>;
}

/** What an operation may do inside the workspace. */
export interface Workspace {
  readonly bytes: Uint8Array<ArrayBuffer>;
  /** Address of the first workspace slot; every slot address is this plus its offset. */
  readonly workspaceStart: number;
  /** Calls a WebAssembly export; if it throws, the instance is retired after cleanup. */
  readonly call: (fn: Export, ...args: number[]) => unknown;
  readonly keypair: Readonly<Record<Level, Export>>;
}

const MESSAGE = workspaceSlot("message");
const WASM32_BYTES = 2 ** 32;

let compiled: WebAssembly.Module | undefined;
let active: Instance | undefined;

function decode(base64: string): Uint8Array<ArrayBuffer> {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) {
    bytes[index] = text.charCodeAt(index);
  }
  return bytes;
}

function fail(problem: string): never {
  throw new Error(`ML-DSA WebAssembly module ${problem}`);
}

function instantiate(module: WebAssembly.Module): Instance {
  const { exports } = new WebAssembly.Instance(module, {});
  const address = (name: string): number => {
    const global = exports[name];
    const value: unknown = global instanceof WebAssembly.Global ? global.value : undefined;
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
      ? value
      : fail(`export ${name} is not an address`);
  };
  const keypair = (level: Level): Export => {
    const name = `mldsa${level}_keypair_internal`;
    const fn = exports[name];
    return typeof fn === "function"
      ? (...args: number[]): unknown => fn(...args)
      : fail(`export ${name} is not a function`);
  };

  const { memory } = exports;
  const buffer = memory instanceof WebAssembly.Memory ? memory.buffer : undefined;
  if (!(buffer instanceof ArrayBuffer)) {
    fail("memory is missing or shared");
  }
  const stackLow = address("__stack_low");
  const stackHigh = address("__stack_high");
  const heapBase = address("__heap_base");
  if (!(stackLow < stackHigh && stackHigh <= heapBase)) {
    fail(`stack [${stackLow}, ${stackHigh}) does not end at or below __heap_base ${heapBase}`);
  }
  const workspaceStart = Math.ceil(heapBase / 16) * 16;
  let end = workspaceStart;
  for (const { name, offset, capacity } of WORKSPACE_SLOTS) {
    const slot = workspaceStart + offset;
    if (!Number.isSafeInteger(slot) || !Number.isSafeInteger(capacity) || slot < end) {
      fail(`workspace slot ${name} overlaps the previous range`);
    }
    end = slot + capacity;
  }
  if (end > buffer.byteLength || buffer.byteLength > WASM32_BYTES) {
    fail(`memory of ${buffer.byteLength} bytes cannot hold the workspace ending at ${end}`);
  }

  return {
    bytes: new Uint8Array(buffer),
    stackLow,
    stackHigh,
    heapBase,
    workspaceStart,
    keypair: { "44": keypair("44"), "65": keypair("65"), "87": keypair("87") },
  };
}

/**
 * Returns the active instance, creating it on first need. Caches the compiled module and the
 * instance only once both succeed; the decoded bytes are released after compilation.
 */
function instance(): Instance {
  if (active !== undefined) {
    return active;
  }
  const module = compiled ?? new WebAssembly.Module(decode(mldsaWasmBase64));
  active = instantiate(module);
  compiled = module;
  return active;
}

/**
 * Clears the whole C stack and the workspace from `__heap_base` through every fixed slot up to
 * the message slot plus `messageLength`. Retires the instance if an export threw or the wipe
 * fails; a failed wipe always throws, keeping any earlier exception.
 */
function release(
  current: Instance,
  messageLength: number,
  exportThrew: boolean,
  earlier: readonly unknown[],
): void {
  try {
    current.bytes.fill(0, current.stackLow, current.stackHigh);
    current.bytes.fill(
      0,
      current.heapBase,
      current.workspaceStart + MESSAGE.offset + messageLength,
    );
  } catch (error) {
    active = undefined;
    throw new AggregateError([...earlier, error], "ML-DSA workspace cleanup failed");
  }
  if (exportThrew) {
    active = undefined;
  }
}

/**
 * Runs `operation` in the workspace of the active instance, then clears it on every path.
 * `messageLength` is the validated length of the message this operation copies, if any.
 */
export function inWorkspace<T>(messageLength: number, operation: (workspace: Workspace) => T): T {
  const current = instance();
  let exportThrew = false;
  const earlier: unknown[] = [];
  try {
    return operation({
      bytes: current.bytes,
      workspaceStart: current.workspaceStart,
      call: (fn, ...args) => {
        try {
          return fn(...args);
        } catch (error) {
          exportThrew = true;
          throw error;
        }
      },
      keypair: current.keypair,
    });
  } catch (error) {
    earlier.push(error);
    throw error;
  } finally {
    release(current, messageLength, exportThrew, earlier);
  }
}
