// Drives a run from the page: one worker at a time, in the order of the plan.
import {
  type BrowserResult,
  type Input,
  LIBRARIES,
  type Library,
  type Measurement,
  type MemorySample,
  type Metric,
  type Plan,
  type StartupTrial,
  type Workload,
} from "./model.ts";
import type { Evidence, Requests } from "./worker.ts";

// The project compiles with the WebWorker library, which has no page globals.
declare const document: EventTarget & {
  readonly visibilityState: string;
  readonly body: { textContent: string };
};

/** Another library for each, and Noble wherever possible: the other two share their C sources. */
const CHECKER: Record<Library, Library> = {
  "ml-dsa": "noble",
  noble: "ml-dsa",
  "mldsa-wasm": "noble",
};

const post = (path: string, body: string) =>
  fetch(new URL(path, location.href), { method: "POST", body });

const hiddenDuring: string[] = [];
let activity = "start";
async function progress(text: string): Promise<void> {
  activity = text;
  document.body.textContent = `Keep this window visible until it closes. ${text}`;
  await post("progress", text);
}

async function visible(): Promise<void> {
  while (document.visibilityState !== "visible") {
    // Listens before the report, because the page may be shown while that is sent.
    const changed = new Promise((resolve) => {
      document.addEventListener("visibilitychange", resolve, { once: true });
    });
    await progress("waiting until the page is visible");
    await changed;
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") {
      hiddenDuring.push(activity);
    }
  });
}

/** Creates a worker and resolves once its script has run. */
function startWorker(): Promise<Worker> {
  const worker = new Worker(new URL("worker.js", location.href), { type: "module" });
  return new Promise((resolve, reject) => {
    worker.addEventListener("message", () => resolve(worker), { once: true });
    worker.addEventListener("error", (event) => reject(new Error(event.message)), { once: true });
  });
}

function send<Kind extends keyof Requests>(
  worker: Worker,
  kind: Kind,
  request: Requests[Kind]["request"],
): Promise<Requests[Kind]["reply"]> {
  return new Promise((resolve, reject) => {
    worker.addEventListener("message", ({ data }) =>
      "error" in data ? reject(new Error(data.error)) : resolve(data.reply),
    );
    worker.addEventListener("error", (event) => reject(new Error(event.message)));
    worker.postMessage({ kind, ...request });
  });
}

/** Answers one request in a new worker. */
async function ask<Kind extends keyof Requests>(
  kind: Kind,
  request: Requests[Kind]["request"],
): Promise<Requests[Kind]["reply"]> {
  const worker = await startWorker();
  try {
    return await send(worker, kind, request);
  } finally {
    worker.terminate();
  }
}

const check = (library: Library, evidence: Evidence) =>
  ask("check", { library: CHECKER[library], evidence });

/** The libraries in an order that moves on by one for each index. */
const rotated = (index: number): Library[] => {
  const first = index % LIBRARIES.length;
  return [...LIBRARIES.slice(first), ...LIBRARIES.slice(0, first)];
};

function decodeInputs(plan: Plan): (name: string | null) => Input {
  const decode = (base64: string) =>
    Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  const inputs = new Map(
    Object.entries(plan.inputs).map(([name, { seed, message, context }]) => [
      name,
      { seed: decode(seed), message: decode(message), context: decode(context) },
    ]),
  );
  const [shortest] = inputs.values();
  return (name) => {
    const input = name === null ? shortest : inputs.get(name);
    if (input === undefined) {
      throw new Error(`the plan has no input ${String(name)}`);
    }
    return input;
  };
}

async function runStartup(plan: Plan, input: Input): Promise<StartupTrial[]> {
  const { startupTrials, firstParameterSet: parameterSet } = plan.settings;
  const order = Array.from({ length: startupTrials }, (_, index) => rotated(index)).flat();
  const replies: (Requests["startup"]["reply"] | { readonly error: string })[] = [];
  for (const [index, library] of order.entries()) {
    await progress(`startup trial ${index + 1} of ${order.length}: ${library}`);
    replies.push(
      await ask("startup", { library, parameterSet, input }).catch((error: unknown) => ({
        error: String(error),
      })),
    );
  }
  // Checking loads another library, so it waits until every trial is timed.
  await progress("checking the startup keys");
  const trials: StartupTrial[] = [];
  for (const [index, library] of order.entries()) {
    const reply = replies[index];
    if (reply === undefined || "error" in reply) {
      trials.push({ library, error: reply?.error ?? "no reply" });
      continue;
    }
    const { evidence, ...times } = reply;
    try {
      const [correct = false] = await check(library, evidence);
      trials.push({ library, ...times, correct });
    } catch (error) {
      trials.push({ library, error: String(error) });
    }
  }
  return trials;
}

async function runWorkload(
  plan: Plan,
  library: Library,
  workload: Workload,
  input: Input,
): Promise<Measurement> {
  try {
    const { warmup, batches, evidence } = await ask("measure", {
      library,
      workload,
      input,
      settings: plan.settings,
      observeMemory: false,
    });
    const accepted = await check(library, evidence);
    return {
      library,
      workload,
      warmup,
      batches: batches.map(({ operations, elapsedMs, rejected }, index) => ({
        operations,
        elapsedMs,
        correct: rejected === 0 && accepted[index] === true,
      })),
    };
  } catch (error) {
    return { library, workload, error: String(error) };
  }
}

async function pageMemory(): Promise<Metric> {
  const measureMemory: unknown = Reflect.get(performance, "measureUserAgentSpecificMemory");
  if (typeof measureMemory !== "function") {
    return { unavailable: "the browser has no measureUserAgentSpecificMemory()" };
  }
  try {
    const { bytes }: { bytes: number } = await measureMemory.call(performance);
    return bytes;
  } catch (error) {
    return { unavailable: String(error) };
  }
}

/** Samples one library in a new worker, with no other worker on the page. */
async function runMemory(
  plan: Plan,
  library: Library,
  workload: Workload,
  input: Input,
): Promise<MemorySample> {
  try {
    const worker = await startWorker();
    try {
      const pageBeforeInitialization = await pageMemory();
      const { wasmLinearCapacity, evidence } = await send(worker, "measure", {
        library,
        workload,
        input,
        settings: { ...plan.settings, batches: 0 },
        observeMemory: true,
      });
      const pageAfterWarmup = await pageMemory();
      const [correct] = await check(library, evidence);
      if (correct !== true) {
        throw new Error("the warm-up gave an incorrect signature");
      }
      return { library, pageBeforeInitialization, pageAfterWarmup, wasmLinearCapacity };
    } finally {
      worker.terminate();
    }
  } catch (error) {
    return { library, error: String(error) };
  }
}

async function run(): Promise<BrowserResult> {
  const plan: Plan = await (await fetch(new URL("plan.json", location.href))).json();
  const inputOf = decodeInputs(plan);
  await visible();
  await progress("measuring the clock");
  const clock = await ask("clock", {});

  const startup = await runStartup(plan, inputOf(null));

  const warm: Measurement[] = [];
  for (const [index, workload] of plan.workloads.entries()) {
    const { parameterSet, operation, input } = workload;
    await progress(
      `workload ${index + 1} of ${plan.workloads.length}: ${parameterSet} ${operation} ${input ?? ""}`,
    );
    for (const library of rotated(index)) {
      warm.push(await runWorkload(plan, library, workload, inputOf(input)));
    }
  }

  const memory: MemorySample[] = [];
  for (const library of LIBRARIES) {
    await progress(`memory of ${library}`);
    const { memoryWorkload } = plan;
    memory.push(await runMemory(plan, library, memoryWorkload, inputOf(memoryWorkload.input)));
  }
  return { userAgent: navigator.userAgent, ...clock, hiddenDuring, startup, warm, memory };
}

try {
  await post("result", JSON.stringify(await run()));
} catch (error) {
  await post("failure", String(error));
}
close();
