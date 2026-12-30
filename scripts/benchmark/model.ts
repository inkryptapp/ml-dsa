// The data that the server, the page and its workers exchange, and the exported JSON layout.
// docs/benchmark.md documents the exported part.

export const LIBRARIES = ["ml-dsa", "noble", "mldsa-wasm"] as const;
export type Library = (typeof LIBRARIES)[number];

export const PARAMETER_SETS = ["ML-DSA-44", "ML-DSA-65", "ML-DSA-87"] as const;
export type ParameterSet = (typeof PARAMETER_SETS)[number];

/** A metric that the host or the library does not provide, with the reason. */
export interface Unavailable {
  readonly unavailable: string;
}
export type Metric = number | Unavailable;

/** Why page memory is missing in a browser without the API, as opposed to a failed measurement. */
export const NO_PAGE_MEMORY_API = "the browser has no measureUserAgentSpecificMemory()";

/**
 * Turns what `observeWasm` saw into a metric. Only Noble works without WebAssembly. Seeing none in
 * another library means that the observation failed.
 */
export function wasmMetric(library: Library, observed: number | undefined): Metric {
  if (observed !== undefined) {
    return observed;
  }
  if (library !== "noble") {
    throw new Error(`no WebAssembly was observed in ${library}`);
  }
  return { unavailable: "the library is JavaScript without WebAssembly" };
}

export interface Settings {
  readonly startupTrials: number;
  /** The set of the first key generation in every startup trial. */
  readonly firstParameterSet: ParameterSet;
  readonly warmupMs: number;
  readonly batches: number;
  readonly batchMs: number;
}

/** The least that the timing contract allows, and what a full run uses. */
export const FULL_SETTINGS: Settings = {
  startupTrials: 20,
  firstParameterSet: "ML-DSA-87",
  warmupMs: 1000,
  batches: 30,
  batchMs: 100,
};

export interface Workload {
  readonly parameterSet: ParameterSet;
  readonly operation: "keygen" | "sign" | "verify";
  /** Name of the input that is signed or verified. Key generation has none. */
  readonly input: string | null;
}

/** The bytes of one input, the same for every library. */
export interface Input {
  readonly seed: Uint8Array<ArrayBuffer>;
  readonly message: Uint8Array<ArrayBuffer>;
  readonly context: Uint8Array<ArrayBuffer>;
}

/** What the page fetches before it starts. Bytes are base64. */
export interface Plan {
  readonly settings: Settings;
  readonly workloads: readonly Workload[];
  /** The warm-up between the two memory samples of each library. */
  readonly memoryWorkload: Workload;
  readonly inputs: Readonly<Record<string, Readonly<Record<keyof Input, string>>>>;
}

/** One timed group of consecutive operations. */
export interface Batch {
  readonly operations: number;
  readonly elapsedMs: number;
  readonly correct: boolean;
}

export interface Warmup {
  readonly operations: number;
  /** The clock time of the operations, without the pauses between them. */
  readonly elapsedMs: number;
  /** Verifications that returned anything but true. */
  readonly rejected: number;
}

export type StartupTrial = { readonly library: Library } & (
  | {
      readonly importMs: number;
      readonly firstKeygenMs: number;
      readonly totalMs: number;
      readonly correct: boolean;
    }
  | { readonly error: string }
);

export type Measurement = { readonly library: Library; readonly workload: Workload } & (
  | { readonly warmup: Warmup; readonly batches: readonly Batch[] }
  | { readonly error: string }
);

export type MemorySample = { readonly library: Library } & (
  | {
      /** Estimates of the whole page and its workers. */
      readonly pageBeforeInitialization: Metric;
      readonly pageAfterWarmup: Metric;
      readonly wasmLinearCapacity: Metric;
    }
  | { readonly error: string }
);

/** What the page posts when it is done. The arrays are in execution order. */
export interface BrowserResult {
  readonly userAgent: string;
  readonly crossOriginIsolated: boolean;
  /** The smallest step of `performance.now()` seen in a worker. */
  readonly timerStepMs: number;
  /** What ran each time the page was or became hidden. */
  readonly hiddenDuring: readonly string[];
  readonly startup: readonly StartupTrial[];
  readonly warm: readonly Measurement[];
  readonly memory: readonly MemorySample[];
}

/** The byte counts of one library. */
export interface Sizes {
  /** The package alone. npm installs its runtime dependencies from their own tarballs. */
  readonly tarballBytes: number;
  /** The minified bundle with the runtime dependencies and any embedded WebAssembly. */
  readonly bundleBytes: number;
  readonly gzipBytes: number;
  /** The binary before its text encoding. The bundle already contains it. */
  readonly wasmBytes: Metric;
}

export interface Metadata {
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly host: {
    readonly hardware: string;
    readonly memoryBytes: number;
    readonly os: string;
    readonly nodeVersion: string;
    /** The one-minute load average per logical core before the run. */
    readonly loadPerCore: number;
    readonly power: string;
  };
  readonly browser: {
    readonly name: string;
    readonly version: string;
    readonly userAgent: string;
    readonly launchArguments: readonly string[];
  };
  readonly build: {
    readonly revision: string;
    /** Whether the tree had no changes, apart from results in docs/benchmarks/. */
    readonly clean: boolean;
    readonly tarballSha256: string;
  };
  readonly packages: Readonly<Record<Library, { readonly name: string; readonly version: string }>>;
  readonly bundler: { readonly name: string; readonly version: string; readonly options: unknown };
  readonly compression: { readonly format: "gzip"; readonly options: unknown };
  readonly responseHeaders: Readonly<Record<string, string>>;
  readonly settings: Settings;
  readonly inputs: readonly {
    readonly name: string;
    readonly messageBytes: number;
    readonly contextBytes: number;
  }[];
}

/** The exported JSON. */
export interface Run extends Omit<BrowserResult, "userAgent"> {
  readonly schema: 1;
  readonly metadata: Metadata;
  readonly sizes: Readonly<Record<Library, Sizes>>;
}
