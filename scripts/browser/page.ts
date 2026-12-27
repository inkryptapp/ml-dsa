// Drives one page: probes the main thread and each kind of worker, posts the report and opens the
// next page that the server names. The query gives the policy of the page and of the workers.
import type { Context, ContextReport, Failure, PageReport, Policy, Probe } from "./model.ts";
import { RECEIVED } from "./serve.ts";
import { settle } from "./violations.ts";

// The project compiles with the WebWorker library, which has no page globals.
declare const document: {
  readonly head: { append(element: unknown): void };
  readonly body: { textContent: string };
  readonly location: { assign(url: string): void };
  createElement(name: "script"): EventTarget & { type: string; src: string };
};
declare const SharedWorker: new (
  url: string,
  options: WorkerOptions,
) => EventTarget & { readonly port: MessagePort };

/** How long a worker may take to reply. */
const REPLY_MS = 10_000;

const query = new URLSearchParams(location.search);
const policyOf = (name: string): Policy =>
  query.get(name) === "blocking" ? "blocking" : "permitting";
const pagePolicy = policyOf("page");
const workerPolicy = policyOf("workers");

class Stopped extends Error {
  readonly failure: Failure;
  constructor(failure: Failure, message: string) {
    super(message);
    this.failure = failure;
  }
}

const describe = (error: unknown) =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

const isOutcome = (value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  "set" in value &&
  typeof value.set === "string" &&
  "operation" in value &&
  typeof value.operation === "string" &&
  "result" in value &&
  (value.result === "expected" ||
    value.result === "unexpected" ||
    (value.result === "threw" &&
      "name" in value &&
      typeof value.name === "string" &&
      "message" in value &&
      typeof value.message === "string" &&
      "compilation" in value &&
      typeof value.compilation === "boolean"));

/** Whether `value` has every field of a probe result, so that it can be judged. */
const isProbe = (value: unknown): value is Probe =>
  typeof value === "object" &&
  value !== null &&
  "secure" in value &&
  typeof value.secure === "boolean" &&
  "wasmBytes" in value &&
  (value.wasmBytes === null || typeof value.wasmBytes === "number") &&
  "outcomes" in value &&
  Array.isArray(value.outcomes) &&
  value.outcomes.every(isOutcome) &&
  "violations" in value &&
  Array.isArray(value.violations) &&
  value.violations.every((violation) => typeof violation === "string");

/** Shows a reply in a diagnostic, even one that JSON cannot represent. */
function show(reply: unknown): string {
  try {
    return JSON.stringify(reply) ?? String(reply);
  } catch {
    return Object.prototype.toString.call(reply);
  }
}

/** Loads /main.js, which imports the package statically and probes this thread. */
function probeMainThread(): Promise<ContextReport> {
  const context = "main thread";
  const policy = pagePolicy;
  return new Promise((resolve) => {
    let thrown = "the module did not run";
    addEventListener("error", (event) => {
      thrown = describe(event.error ?? event.message);
    });
    const script = document.createElement("script");
    script.type = "module";
    script.src = "/main.js";
    script.addEventListener("load", async () => {
      await settle();
      const probe: unknown = Reflect.get(globalThis, "mainThreadProbe");
      resolve(
        isProbe(probe)
          ? { context, policy, ...probe }
          : { context, policy, failure: "import", message: thrown },
      );
    });
    script.addEventListener("error", () => {
      resolve({ context, policy, failure: "import", message: "the module graph did not load" });
    });
    document.head.append(script);
  });
}

/** Settles like `promise`, or rejects with `failure()` if that takes longer than REPLY_MS. */
function within<T>(promise: Promise<T>, failure: () => Stopped): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(failure()), REPLY_MS);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/**
 * Starts `script` as a worker of the given kind, sends it a request and resolves with the reply.
 * An error before the worker acknowledges the request, or no acknowledgment, rejects as an import
 * failure, because Firefox and WebKit do not report every module that fails. A later error, or a
 * missing or unreadable reply, rejects as a communication failure.
 */
async function ask(context: Exclude<Context, "main thread">, script: string): Promise<unknown> {
  const url = `/${script}.js?csp=${workerPolicy}`;
  const channel = new MessageChannel();
  let fail: (failure: Stopped) => void = () => {};
  let acknowledged = false;
  const replied = new Promise((resolve, reject) => {
    fail = reject;
    channel.port1.addEventListener("message", ({ data }) => {
      if (data === RECEIVED) {
        acknowledged = true;
      } else {
        resolve(data);
      }
    });
    channel.port1.addEventListener("messageerror", () => {
      reject(new Stopped("communication", "the reply could not be deserialized"));
    });
    channel.port1.start();
  });
  const reply = () =>
    within(replied, () =>
      acknowledged
        ? new Stopped("communication", `no reply within ${REPLY_MS} ms`)
        : new Stopped("import", `the module did not run within ${REPLY_MS} ms`),
    );
  const failed = (event: Event) => {
    const message = "message" in event ? String(event.message) : `${event.type} event`;
    fail(new Stopped(acknowledged ? "communication" : "import", message));
  };

  switch (context) {
    case "dedicated worker": {
      const worker = new Worker(url, { type: "module" });
      worker.addEventListener("error", failed);
      worker.postMessage(null, [channel.port2]);
      try {
        return await reply();
      } finally {
        worker.terminate();
      }
    }
    case "shared worker": {
      const worker = new SharedWorker(url, { type: "module" });
      worker.addEventListener("error", failed);
      worker.port.postMessage(null, [channel.port2]);
      try {
        return await reply();
      } finally {
        worker.port.close();
      }
    }
    case "service worker": {
      const registration = await within(
        navigator.serviceWorker
          .register(url, { type: "module", scope: `/${script}-${workerPolicy}/` })
          .catch((error: unknown) => {
            throw new Stopped("import", describe(error));
          }),
        () => new Stopped("import", `the registration did not settle within ${REPLY_MS} ms`),
      );
      try {
        const worker = registration.installing ?? registration.waiting ?? registration.active;
        worker?.postMessage(null, [channel.port2]);
        return await reply();
      } finally {
        await registration.unregister();
      }
    }
  }
}

/** Starts a control worker that imports no package, then the worker that probes the package. */
async function probeWorker(context: Exclude<Context, "main thread">): Promise<ContextReport> {
  const policy = workerPolicy;
  try {
    await ask(context, "control");
  } catch (error) {
    const message = error instanceof Stopped ? error.message : describe(error);
    return { context, policy, failure: "startup", message };
  }
  try {
    const reply = await ask(context, "worker");
    return isProbe(reply)
      ? { context, policy, ...reply }
      : {
          context,
          policy,
          failure: "communication",
          message: `unexpected reply ${show(reply)}`,
        };
  } catch (error) {
    return error instanceof Stopped
      ? { context, policy, failure: error.failure, message: error.message }
      : { context, policy, failure: "import", message: describe(error) };
  }
}

const contexts = [
  await probeMainThread(),
  ...(await Promise.all(
    (["dedicated worker", "shared worker", "service worker"] as const).map(probeWorker),
  )),
];
const report: PageReport = {
  page: pagePolicy,
  workers: workerPolicy,
  userAgent: navigator.userAgent,
  contexts,
};
const response = await fetch("/report", { method: "POST", body: JSON.stringify(report) });
const next = await response.text();
if (!response.ok) {
  document.body.textContent = `The server refused this report with status ${response.status}. Another tab may have sent it already.`;
} else if (next === "") {
  document.body.textContent = "Done. You can close this tab.";
} else {
  document.location.assign(next);
}
