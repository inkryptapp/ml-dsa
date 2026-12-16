/** What a library gave to WebAssembly and got back. Empty for a library that uses none. */
export interface WasmObservation {
  readonly binaryBytes: number[];
  readonly memories: WebAssembly.Memory[];
}

/**
 * Records the size of every module binary and every exported memory from now on, because neither
 * library exposes them. ml-dsa constructs `WebAssembly.Module` and `WebAssembly.Instance`, and
 * mldsa-wasm calls `WebAssembly.instantiate` with the bytes. Never use this where time is measured.
 */
export function observeWasm(): { observation: WasmObservation; restore: () => void } {
  const observation: WasmObservation = { binaryBytes: [], memories: [] };
  const record = (instance: WebAssembly.Instance) => {
    observation.memories.push(
      ...Object.values(instance.exports).filter((value) => value instanceof WebAssembly.Memory),
    );
  };
  const { Module, Instance, instantiate } = WebAssembly;
  WebAssembly.Module = new Proxy(Module, {
    construct: (target, args: [BufferSource]) => {
      observation.binaryBytes.push(args[0].byteLength);
      return new target(...args);
    },
  });
  WebAssembly.Instance = new Proxy(Instance, {
    construct: (target, args: [WebAssembly.Module, WebAssembly.Imports?]) => {
      const instance = new target(...args);
      record(instance);
      return instance;
    },
  });
  const instantiateBytes: (
    bytes: BufferSource,
    imports?: WebAssembly.Imports,
  ) => Promise<WebAssembly.WebAssemblyInstantiatedSource> = instantiate;
  WebAssembly.instantiate = new Proxy(instantiate, {
    apply: async (_target, _self, [bytes, imports]: [BufferSource, WebAssembly.Imports?]) => {
      const result = await instantiateBytes(bytes, imports);
      observation.binaryBytes.push(bytes.byteLength);
      record(result.instance);
      return result;
    },
  });
  return {
    observation,
    restore: () => Object.assign(WebAssembly, { Module, Instance, instantiate }),
  };
}
