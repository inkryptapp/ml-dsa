// Private Node.js access to the WebAssembly behind the installed package. It replaces the
// global WebAssembly.Module and WebAssembly.Instance constructors of the test process, so the
// package compiles its own embedded bytes and runs its own cleanup while a test watches the
// compiled bytes and linear memory, and may inject failures at an export or at initialization.
// Nothing here ships in the package.
import { afterAll, afterEach, expect } from "vitest";

import { WORKSPACE } from "../../src/workspace.ts";

export interface Observed {
  /** The real exports; tests call nothing through them. */
  readonly exports: WebAssembly.Exports;
  /** The whole linear memory of this instance, retained across failures. */
  readonly memory: Uint8Array<ArrayBuffer>;
  readonly stackLow: number;
  readonly stackHigh: number;
  readonly heapBase: number;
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
const fill = Object.getOwnPropertyDescriptor(Uint8Array.prototype, "fill");
afterEach(() => {
  Object.assign(WebAssembly, original);
  if (fill === undefined) {
    Reflect.deleteProperty(Uint8Array.prototype, "fill");
  } else {
    Object.defineProperty(Uint8Array.prototype, "fill", fill);
  }
});
afterAll(() => {
  expect(WebAssembly.Module).toBe(original.Module);
  expect(WebAssembly.Instance).toBe(original.Instance);
  expect(Object.getOwnPropertyDescriptor(Uint8Array.prototype, "fill")).toEqual(fill);
});

function observe(exports: WebAssembly.Exports): Observed {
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
  return {
    exports,
    memory: new Uint8Array(memory.buffer),
    stackLow: address("__stack_low"),
    stackHigh: address("__stack_high"),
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

/** Replaces the named exports, keeping the others. */
export function withExports(
  real: Observed,
  replacements: Readonly<Record<string, WebAssembly.ExportValue>>,
): WebAssembly.Exports {
  return { ...real.exports, ...replacements };
}

/**
 * Makes `fill` throw on views of any intercepted memory until `restore` runs or the current
 * test ends. The package clears its workspace with `fill`, so this makes its cleanup fail.
 */
export function failCleanup(interception: Interception): { restore: () => void } {
  const realFill = Uint8Array.prototype.fill;
  Object.defineProperty(Uint8Array.prototype, "fill", {
    configurable: true,
    writable: true,
    value: function (this: Uint8Array, ...args: Parameters<Uint8Array["fill"]>) {
      if (interception.instances.some((instance) => instance.memory.buffer === this.buffer)) {
        throw new Error("injected cleanup failure");
      }
      return realFill.apply(this, args);
    },
  });
  return { restore: () => Reflect.deleteProperty(Uint8Array.prototype, "fill") };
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
