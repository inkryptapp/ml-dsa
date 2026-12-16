// Stands in for a browser, so that CI can run the real page, worker and library bundles. It
// downloads them from the benchmark server and runs them with the few page APIs that they use.
// The page starts hidden and is shown while it reports that it waits. It is hidden once more during
// the first startup trial. Usage:
// node browser.ts <url> <directory for the downloads>
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker as NodeWorker } from "node:worker_threads";

const [, , url = "", directory = ""] = process.argv;
mkdirSync(directory);
writeFileSync(join(directory, "package.json"), '{ "type": "module" }');

const html = await (await fetch(url)).text();
const page = /<script type="module" src="([^"]+)">/.exec(html)?.[1] ?? "";
for (const name of [page, "worker.js", "ml-dsa.js", "noble.js", "mldsa-wasm.js"]) {
  const response = await fetch(new URL(name, url));
  if (!response.ok || response.headers.get("content-type") !== "text/javascript") {
    throw new Error(`cannot load ${name}`);
  }
  writeFileSync(join(directory, name), await response.text());
}

class PageDocument extends EventTarget {
  visibilityState = "hidden";
  readonly body = { textContent: "" };
}
const document = new PageDocument();
function setVisibility(state: "visible" | "hidden"): void {
  document.visibilityState = state;
  document.dispatchEvent(new Event("visibilitychange"));
}

const request = globalThis.fetch;
globalThis.fetch = (input, init) => {
  if (init?.body === "waiting until the page is visible") {
    setVisibility("visible");
  }
  return request(input, init);
};

let workers = 0;
class PageWorker extends EventTarget {
  readonly #worker: NodeWorker;
  constructor(script: URL) {
    super();
    this.#worker = new NodeWorker(new URL("browser-worker.ts", import.meta.url), {
      workerData: pathToFileURL(join(directory, basename(script.pathname))).href,
    });
    this.#worker.on("message", (data) => this.dispatchEvent(new MessageEvent("message", { data })));
    this.#worker.on("error", (error) => {
      this.dispatchEvent(Object.assign(new Event("error"), { message: String(error) }));
    });
    // The first worker reads the clock and the second one runs the first startup trial.
    workers += 1;
    setVisibility(workers === 2 ? "hidden" : "visible");
  }
  postMessage(data: unknown): void {
    this.#worker.postMessage(data);
  }
  terminate(): void {
    void this.#worker.terminate();
  }
}

Object.assign(globalThis, { document, location: { href: url }, Worker: PageWorker, close() {} });
await import(pathToFileURL(join(directory, page)).href);
