// Runs one library in a dedicated worker. The page creates a new worker for every request, waits
// until it is ready and sends exactly one, so nothing measured here includes worker creation.
import { withLibrary } from "./adapters.ts";
import {
  type Input,
  type Library,
  type Metric,
  type ParameterSet,
  type Settings,
  type Warmup,
  type Workload,
  wasmMetric,
} from "./model.ts";
import { observeWasm } from "./observe-wasm.ts";

type Bytes = Uint8Array<ArrayBuffer>;

/** Results that another library has to accept before the measurement counts as correct. */
export interface Evidence {
  readonly parameterSet: ParameterSet;
  readonly message: Bytes;
  readonly context: Bytes;
  readonly signed: readonly { readonly publicKey: Bytes; readonly signature: Bytes }[];
}

export interface Requests {
  clock: {
    request: object;
    reply: { readonly timerStepMs: number; readonly crossOriginIsolated: boolean };
  };
  startup: {
    request: {
      readonly library: Library;
      readonly parameterSet: ParameterSet;
      readonly input: Input;
    };
    reply: {
      readonly importMs: number;
      readonly firstKeygenMs: number;
      readonly totalMs: number;
      readonly evidence: Evidence;
    };
  };
  measure: {
    request: {
      readonly library: Library;
      readonly workload: Workload;
      /** The input to sign or verify. Key generation uses it only to check the generated keys. */
      readonly input: Input;
      readonly settings: Pick<Settings, "warmupMs" | "batches" | "batchMs">;
      /** Looks for the linear memory, with hooks that a timed worker must not have. */
      readonly observeMemory: boolean;
    };
    reply: {
      readonly warmup: Warmup;
      /** One entry of `evidence.signed` belongs to each batch, if there are any. */
      readonly batches: readonly TimedBatch[];
      readonly evidence: Evidence;
      readonly wasmLinearCapacity: Metric;
    };
  };
  check: { request: { readonly library: Library; readonly evidence: Evidence }; reply: boolean[] };
}

export type Request = {
  [Kind in keyof Requests]: { readonly kind: Kind } & Requests[Kind]["request"];
}[keyof Requests];

interface TimedBatch {
  readonly operations: number;
  readonly elapsedMs: number;
  /** Verifications that returned anything but true. Always 0 for other operations. */
  readonly rejected: number;
}

const moduleUrl = (library: Library) => new URL(`${library}.js`, import.meta.url).href;

/** Finds the smallest step between two clock readings that differ, within 50 ms. */
function clock(): Requests["clock"]["reply"] {
  let timerStepMs = Number.POSITIVE_INFINITY;
  let previous = performance.now();
  const end = previous + 50;
  while (previous < end) {
    const now = performance.now();
    if (now > previous) {
      timerStepMs = Math.min(timerStepMs, now - previous);
      previous = now;
    }
  }
  return { timerStepMs, crossOriginIsolated };
}

async function startup({
  library,
  parameterSet,
  input: { message, context },
}: Requests["startup"]["request"]): Promise<Requests["startup"]["reply"]> {
  const start = performance.now();
  return withLibrary(library, moduleUrl(library), parameterSet, async (adapter) => {
    const imported = performance.now();
    const generated = adapter.keygen();
    const pair = generated instanceof Promise ? await generated : generated;
    const end = performance.now();

    const signature = new Uint8Array(await adapter.sign(pair.privateKey, message, context));
    const publicKey = await adapter.exportPublicKey(pair.publicKey);
    return {
      importMs: imported - start,
      firstKeygenMs: end - imported,
      totalMs: end - start,
      evidence: { parameterSet, message, context, signed: [{ publicKey, signature }] },
    };
  });
}

interface RawBatch<Result> {
  readonly operations: number;
  readonly elapsedMs: number;
  /** Operations that returned true, as only a successful verification does. */
  readonly accepted: number;
  readonly last: Result;
}

/**
 * Repeats an operation, one at a time, until at least `minimumMs` have passed. Awaits only a
 * promise, so a synchronous library is timed through its return.
 */
async function batch<Result>(
  operation: () => Result | Promise<Result>,
  minimumMs: number,
): Promise<RawBatch<Result>> {
  let operations = 0;
  let accepted = 0;
  let last: Result;
  let elapsedMs: number;
  const start = performance.now();
  do {
    const result = operation();
    last = result instanceof Promise ? await result : result;
    operations += 1;
    if (last === true) {
      accepted += 1;
    }
    elapsedMs = performance.now() - start;
  } while (elapsedMs < minimumMs);
  return { operations, elapsedMs, accepted, last };
}

/**
 * Lets pending tasks run. mldsa-wasm wipes discarded keys in a FinalizationRegistry callback, which
 * is a task, and a batch awaits only promises. Every library gets the same pauses, off the clock.
 */
const eventLoopTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function measure({
  library,
  workload: { parameterSet, operation },
  input: { seed, message, context },
  settings,
  observeMemory,
}: Requests["measure"]["request"]): Promise<Requests["measure"]["reply"]> {
  const observed = observeMemory ? observeWasm().observation : undefined;
  return withLibrary(library, moduleUrl(library), parameterSet, async (adapter) => {
    /**
     * Times `timed`, then turns the last result of each batch into evidence. Without batches, as in
     * the memory phase, the evidence is the last result of the warm-up.
     */
    const collect = async <Result>(
      timed: () => Result | Promise<Result>,
      prove: (last: Result) => Promise<Evidence["signed"][number]>,
    ) => {
      const rejectedIn = ({ operations, accepted }: RawBatch<Result>) =>
        operation === "verify" ? operations - accepted : 0;
      let lastOfWarmup: Result[] = [];
      const warmup = { operations: 0, elapsedMs: 0, rejected: 0 };
      while (warmup.elapsedMs < settings.warmupMs) {
        const done = await batch(timed, settings.batchMs);
        warmup.operations += done.operations;
        warmup.elapsedMs += done.elapsedMs;
        warmup.rejected += rejectedIn(done);
        lastOfWarmup = [done.last];
        await eventLoopTurn();
      }
      const batches: RawBatch<Result>[] = [];
      for (let index = 0; index < settings.batches; index++) {
        batches.push(await batch(timed, settings.batchMs));
        await eventLoopTurn();
      }
      const signed: Evidence["signed"][number][] = [];
      for (const last of settings.batches > 0 ? batches.map((done) => done.last) : lastOfWarmup) {
        signed.push(await prove(last));
      }
      return {
        warmup,
        batches: batches.map((done) => ({
          operations: done.operations,
          elapsedMs: done.elapsedMs,
          rejected: rejectedIn(done),
        })),
        evidence: { parameterSet, message, context, signed },
        wasmLinearCapacity:
          observed === undefined
            ? { unavailable: "not observed while time is measured" }
            : wasmMetric(library, observed.memories[0]?.buffer.byteLength),
      };
    };

    if (operation === "keygen") {
      return collect(
        () => adapter.keygen(),
        async (generated) => ({
          publicKey: await adapter.exportPublicKey(generated.publicKey),
          signature: new Uint8Array(await adapter.sign(generated.privateKey, message, context)),
        }),
      );
    }
    const pair = await adapter.fromSeed(seed);
    const publicKey = await adapter.exportPublicKey(pair.publicKey);
    if (operation === "sign") {
      return collect<Bytes | ArrayBuffer>(
        () => adapter.sign(pair.privateKey, message, context),
        async (last) => ({ publicKey, signature: new Uint8Array(last) }),
      );
    }
    const signature = new Uint8Array(await adapter.sign(pair.privateKey, message, context));
    const altered = signature.slice();
    altered[0] = (altered[0] ?? 0) ^ 1;
    if ((await adapter.verify(pair.publicKey, message, altered, context)) !== false) {
      throw new Error("an altered signature was not rejected");
    }
    return collect(
      () => adapter.verify(pair.publicKey, message, signature, context),
      async () => ({ publicKey, signature }),
    );
  });
}

async function check({
  library,
  evidence: { parameterSet, message, context, signed },
}: Requests["check"]["request"]): Promise<boolean[]> {
  return withLibrary(library, moduleUrl(library), parameterSet, async (adapter) => {
    const results: boolean[] = [];
    for (const { publicKey, signature } of signed) {
      const key = await adapter.importPublicKey(publicKey);
      results.push(await adapter.verify(key, message, signature, context));
    }
    return results;
  });
}

async function answer(request: Request) {
  switch (request.kind) {
    case "clock":
      return clock();
    case "startup":
      return startup(request);
    case "measure":
      return measure(request);
    case "check":
      return check(request);
  }
}

addEventListener("message", (event: MessageEvent<Request>) => {
  answer(event.data).then(
    (reply) => postMessage({ reply }),
    (error: unknown) => postMessage({ error: String(error) }),
  );
});
postMessage("ready");
