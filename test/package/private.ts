// Private Node.js access to the WebAssembly behind the installed package. It replaces the
// global WebAssembly.Module and WebAssembly.Instance constructors of the test process, so the
// package compiles its own embedded bytes and runs its own cleanup while a test watches the
// compiled bytes and linear memory, and may inject failures at an export or at initialization.
// Nothing here ships in the package.
import { afterAll, afterEach, expect } from "vitest";

import { WORKSPACE } from "../../src/workspace.ts";

export interface Observed {
  /** The real exports. */
  readonly exports: WebAssembly.Exports;
  /** The whole linear memory of this instance, retained across failures. */
  readonly memory: Uint8Array<ArrayBuffer>;
  readonly stackLow: number;
  readonly stackHigh: number;
  readonly heapBase: number;
  /** The static data as instantiated, before the package runs. */
  readonly staticData: Uint8Array;
  /** Address of the message slot, where the keygen wipe range ends. */
  readonly messageSlot: number;
}

export interface Hooks {
  /** Runs before each compilation and may throw to fail it. */
  beforeCompile?: () => void;
  /**
   * Returns the exports the package sees for a new instance, or throws to fail instantiation.
   * Defaults to the real exports.
   */
  exports?: (real: Observed) => WebAssembly.Exports;
}

export interface Interception {
  readonly hooks: Hooks;
  /** Bytes passed to each WebAssembly.Module construction, in order. */
  readonly compiled: Uint8Array[];
  /** Every instance created, including those whose initialization the package rejected. */
  readonly instances: Observed[];
}

const original = { Module: WebAssembly.Module, Instance: WebAssembly.Instance };
/**
 * The Uint8Array methods that tests may replace to fail a copy or the cleanup. They live on the
 * shared %TypedArray%.prototype, so a replacement is an own property of Uint8Array.prototype.
 */
const PATCHED = ["fill", "set", "slice"] as const;

function patch(
  key: (typeof PATCHED)[number],
  value: (this: Uint8Array, ...args: never[]) => unknown,
) {
  Object.defineProperty(Uint8Array.prototype, key, { configurable: true, writable: true, value });
}

/** Undoes `intercept`, `failCleanup`, `failCopyIn` and `failCopyOut`. Runs after every test. */
export function restore(): void {
  Object.assign(WebAssembly, original);
  for (const key of PATCHED) {
    Reflect.deleteProperty(Uint8Array.prototype, key);
  }
}
afterEach(restore);
afterAll(() => {
  expect(WebAssembly.Module).toBe(original.Module);
  expect(WebAssembly.Instance).toBe(original.Instance);
  expect(PATCHED.filter((key) => Object.hasOwn(Uint8Array.prototype, key))).toEqual([]);
});

/** Checks the exports of a module instance and returns what a test may inspect. */
export function observe(exports: WebAssembly.Exports): Observed {
  const address = (name: string): number => {
    const global = exports[name];
    if (!(global instanceof WebAssembly.Global) || typeof global.value !== "number") {
      throw new Error(`${name} is not a numeric global`);
    }
    return global.value;
  };
  const { memory } = exports;
  if (!(memory instanceof WebAssembly.Memory) || !(memory.buffer instanceof ArrayBuffer)) {
    throw new Error("memory is not an unshared WebAssembly.Memory");
  }
  const heapBase = address("__heap_base");
  const stackHigh = address("__stack_high");
  return {
    exports,
    memory: new Uint8Array(memory.buffer),
    stackLow: address("__stack_low"),
    stackHigh,
    staticData: new Uint8Array(memory.buffer).slice(stackHigh, heapBase),
    heapBase,
    messageSlot: Math.ceil(heapBase / 16) * 16 + WORKSPACE.message.offset,
  };
}

/** Intercepts compilation and instantiation until the current test ends. */
export function intercept(hooks: Hooks = {}): Interception {
  const interception: Interception = { hooks, compiled: [], instances: [] };
  Object.assign(WebAssembly, {
    Module: function Module(bytes: Uint8Array<ArrayBuffer>) {
      interception.compiled.push(bytes.slice());
      hooks.beforeCompile?.();
      return new original.Module(bytes);
    },
    Instance: function Instance(module: WebAssembly.Module, imports?: WebAssembly.Imports) {
      const observed = observe(new original.Instance(module, imports).exports);
      interception.instances.push(observed);
      return { exports: hooks.exports?.(observed) ?? observed.exports };
    },
  });
  return interception;
}

/** Returns the only instance created so far, failing if there is none or more than one. */
export function onlyInstance(instances: readonly Observed[]): Observed {
  const [instance] = instances;
  if (instance === undefined || instances.length > 1) {
    throw new Error("expected one instance");
  }
  return instance;
}

/** Replaces the named exports, keeping the others. */
export function withExports(
  real: Observed,
  replacements: Readonly<Record<string, WebAssembly.ExportValue>>,
): WebAssembly.Exports {
  return { ...real.exports, ...replacements };
}

/** Results other than 0 that tests make a C function return: negative error codes and positives. */
export const C_ERRORS = [-1, -2, -3, -4, -5, -6, -7, -8, -9, 1, 6] as const;

/** The two ranges the package clears: the whole stack and the workspace from the heap base. */
export const WIPES = ["stack", "workspace"] as const;

/**
 * Makes the `fill` that starts the given wipe of any intercepted memory throw `error` until
 * `restore` runs or the current test ends. The package clears its memory with `fill`, so this
 * makes that part of its cleanup fail.
 */
export function failCleanup(
  interception: Interception,
  wipe: (typeof WIPES)[number] = "stack",
): { error: Error; restore: () => void } {
  const error = new Error(`injected ${wipe} cleanup failure`);
  const { fill } = Uint8Array.prototype;
  patch("fill", function (...args: Parameters<Uint8Array["fill"]>) {
    const [, start] = args;
    const failing = interception.instances.some(
      (instance) =>
        instance.memory.buffer === this.buffer &&
        start === (wipe === "stack" ? instance.stackLow : instance.heapBase),
    );
    if (failing) {
      throw error;
    }
    return fill.apply(this, args);
  });
  return { error, restore: () => Reflect.deleteProperty(Uint8Array.prototype, "fill") };
}

/**
 * Makes the next copy of `source` into the memory of `instance` stop halfway and throw `failure`.
 * The package copies its inputs with `set`.
 */
export function failCopyIn(instance: Observed, source: Uint8Array, failure: unknown): void {
  const { set } = Uint8Array.prototype;
  patch("set", function (array: Uint8Array, offset?: number) {
    if (this.buffer !== instance.memory.buffer || array !== source) {
      set.call(this, array, offset);
      return;
    }
    Reflect.deleteProperty(Uint8Array.prototype, "set");
    set.call(this, source.subarray(0, source.length / 2), offset);
    throw failure;
  });
}

/**
 * Makes the next copy out of the memory of `instance` throw `failure` once it has copied. The
 * package copies its outputs with `slice`.
 */
export function failCopyOut(instance: Observed, failure: unknown): void {
  const { slice } = Uint8Array.prototype;
  patch("slice", function (...args: Parameters<Uint8Array["slice"]>) {
    if (this.buffer !== instance.memory.buffer) {
      return slice.apply(this, args);
    }
    Reflect.deleteProperty(Uint8Array.prototype, "slice");
    slice.apply(this, args);
    throw failure;
  });
}

/** Returns what `run` throws, failing if it returns. */
export function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected an exception");
}

/** Requires an AggregateError whose `errors` are exactly these objects, in order. */
export function expectAggregated(error: unknown, expected: readonly unknown[]): void {
  expect(error).toBeInstanceOf(AggregateError);
  const errors: unknown[] = error instanceof AggregateError ? error.errors : [];
  expect(errors).toHaveLength(expected.length);
  expected.forEach((item, index) => expect(errors[index]).toBe(item));
}

/** Makes any compilation fail, so that a defect cannot initialize the shared package. */
export function blockWebAssembly(): Interception {
  return intercept({
    beforeCompile: () => {
      throw new Error("unexpected WebAssembly compilation");
    },
  });
}

/** Compares whole memory ranges; `toEqual` visits each byte in JavaScript, which is slow. */
export function sameBytes(
  actual: Uint8Array | undefined,
  expected: Uint8Array | undefined,
): boolean {
  return actual !== undefined && expected !== undefined && Buffer.compare(actual, expected) === 0;
}

/**
 * Fills the promised wipe ranges of an operation on `messageLength` message bytes with nonzero
 * bytes. Returns a check that they are zero and that nothing else in memory changed.
 */
export function prefill(instance: Observed, messageLength = 0): () => void {
  const { memory, stackLow, stackHigh, heapBase, messageSlot, staticData } = instance;
  const end = messageSlot + messageLength;
  memory.fill(0xa5, stackLow, stackHigh);
  memory.fill(0xa5, heapBase, end);
  memory.fill(0x5a, end);
  const beyond = memory.slice(end);
  return () => {
    expect(memory.subarray(stackLow, stackHigh).every((byte) => byte === 0)).toBe(true);
    expect(memory.subarray(heapBase, end).every((byte) => byte === 0)).toBe(true);
    expect(sameBytes(memory.subarray(stackHigh, heapBase), staticData)).toBe(true);
    expect(sameBytes(memory.subarray(end), beyond)).toBe(true);
  };
}
