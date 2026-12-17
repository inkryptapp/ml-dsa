// Serves the browser procedure on the loopback interface, a secure context, and collects what each
// page reports. The first page has a permitting policy and its workers a blocking one. The second
// page swaps them, so each context runs once under each policy and the policies stay independent.
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { text } from "node:stream/consumers";

import { loadPinnedInventory } from "../../test/inventory/inventory.ts";
import { EXPORT_NAMES } from "../../test/package/load.ts";
import type { Open } from "../benchmark/server.ts";
import { CSP, type KnownAnswers, PAGES, type PageReport, type Policy } from "./model.ts";

/**
 * A run with no request for this long has stopped. A worker that never answers makes a page wait at
 * most 40 seconds.
 */
const SILENCE_MS = 60_000;

export interface Site {
  /** The ES module of the package, served as /ml-dsa.js. */
  readonly packageModule: string | Buffer;
  /** Replacements for served files by path, to simulate failures. */
  readonly replace?: Readonly<Record<string, string>>;
}

export interface Collected {
  readonly pages: readonly PageReport[];
  /** The path of every request, without its query, in order of arrival. */
  readonly requests: readonly string[];
  /** Why the server stopped waiting before every page reported, or null if all did. */
  readonly stopped: string | null;
}

export interface Limits {
  /** How long a launched browser may take to ask for the page. Null waits for a person. */
  readonly startupMs?: number | null;
  /** How long the run may go without a request once the page has asked for something. */
  readonly silenceMs?: number;
}

/** The first pinned ACVP signing case of each set with a seed, a context and supplied randomness. */
function pickKnownAnswers(): KnownAnswers {
  const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
  const { applicable } = loadPinnedInventory();
  return Object.entries(EXPORT_NAMES).map(([set, exportName]) => {
    const [answer] = applicable.flatMap((vector) =>
      vector.kind === "acvp-siggen" &&
      vector.location.parameterSet === set &&
      vector.key.format === "seed" &&
      vector.input.signatureInterface === "external" &&
      vector.input.context.length > 0 &&
      vector.rnd !== undefined
        ? [
            {
              set: vector.location.parameterSet,
              exportName,
              seed: hex(vector.key.seed),
              message: hex(vector.input.message),
              context: hex(vector.input.context),
              randomness: hex(vector.rnd),
              publicKey: hex(vector.publicKey),
              signature: hex(vector.signature),
            },
          ]
        : [],
    );
    if (answer === undefined) {
      throw new Error(`no pinned ACVP signing case for ${set}`);
    }
    return answer;
  });
}

let answers: KnownAnswers | undefined;
/** Parses the pinned vectors once per process, because that blocks for about 200 ms. */
const knownAnswers = () => (answers ??= pickKnownAnswers());

const script = (name: string) =>
  stripTypeScriptTypes(readFileSync(join(import.meta.dirname, name), "utf8"));

/**
 * Serves `site`, opens the first page and resolves with the reports of all pages. If a limit runs
 * out first, it resolves with the reports that arrived and the reason that it stopped.
 */
export async function collectReports(
  site: Site,
  open: Open,
  { startupMs = SILENCE_MS, silenceMs = SILENCE_MS }: Limits = {},
): Promise<Collected> {
  const html = `<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <title>ml-dsa in browser contexts</title>
  <link rel="icon" href="data:,">
  <script type="module" src="/page.ts"></script>
  <body>Running. Keep this tab open.</body>
</html>
`;
  const modules = new Map<string, string | Buffer>([
    ["/page.ts", script("page.ts")],
    ["/model.ts", script("model.ts")],
    ["/probe.ts", script("probe.ts")],
    ["/serve.ts", script("serve.ts")],
    ["/violations.ts", script("violations.ts")],
    ["/answers.js", `export const ANSWERS = ${JSON.stringify(knownAnswers())};\n`],
    ["/ml-dsa.js", site.packageModule],
    // The entry modules import the package statically.
    [
      "/main.js",
      `import { violations } from "/violations.ts";
import * as installed from "/ml-dsa.js";
import { ANSWERS } from "/answers.js";
import { probe } from "/probe.ts";
globalThis.mainThreadProbe = { ...probe(installed, ANSWERS), violations };
`,
    ],
    [
      "/worker.js",
      `import { settle, violations } from "/violations.ts";
import * as installed from "/ml-dsa.js";
import { ANSWERS } from "/answers.js";
import { probe } from "/probe.ts";
import { serve } from "/serve.ts";
serve(async () => {
  const result = probe(installed, ANSWERS);
  await settle();
  return { ...result, violations };
});
`,
    ],
    // Imports no package, to tell a worker that does not start from one that cannot import.
    ["/control.js", `import { serve } from "/serve.ts";\nserve(() => "started");\n`],
    ...Object.entries(site.replace ?? {}),
  ]);
  /** Workers follow the policy of their own response. Other module scripts ignore it. */
  const workerScripts = new Set(["/worker.js", "/control.js"]);

  const pages: PageReport[] = [];
  const requests: string[] = [];
  let resolve: (collected: Collected) => void = () => {};
  const promise = new Promise<Collected>((onResolve) => {
    resolve = onResolve;
  });
  let silence: ReturnType<typeof setTimeout> | undefined;
  /** Fails the run unless another request arrives within `ms`. */
  const expectRequestWithin = (ms: number) => {
    clearTimeout(silence);
    silence = setTimeout(() => {
      resolve({
        pages,
        requests,
        stopped: `no request for ${ms} ms after ${pages.length} reports`,
      });
    }, ms);
  };
  const pageUrl = (index: number) => {
    const policies = PAGES[index];
    return policies === undefined ? "" : `/?page=${policies.page}&workers=${policies.workers}`;
  };

  /** The report in `body`, if it is the one that the next page in PAGES sends. */
  const nextPage = (body: unknown): body is PageReport => {
    const expected = PAGES[pages.length];
    return (
      expected !== undefined &&
      typeof body === "object" &&
      body !== null &&
      "page" in body &&
      body.page === expected.page &&
      "workers" in body &&
      body.workers === expected.workers &&
      "contexts" in body &&
      Array.isArray(body.contexts)
    );
  };

  const server = createServer((request, response) => {
    expectRequestWithin(silenceMs);
    const url = new URL(request.url ?? "/", "http://localhost");
    requests.push(url.pathname);
    const policy = (name: string): Policy =>
      url.searchParams.get(name) === "blocking" ? "blocking" : "permitting";
    const headers = { "cache-control": "no-store" };
    if (request.method === "POST" && url.pathname === "/report") {
      if (request.headers.origin !== `http://127.0.0.1:${request.socket.localPort}`) {
        response.writeHead(403, headers).end();
        return;
      }
      text(request).then(
        (body) => {
          let report: unknown;
          try {
            report = JSON.parse(body);
          } catch {
            response.writeHead(400, headers).end();
            return;
          }
          // A page out of order, such as one in a second tab, would hide a missing page.
          if (!nextPage(report)) {
            response.writeHead(409, headers).end();
            return;
          }
          pages.push(report);
          response.writeHead(200, headers).end(pageUrl(pages.length));
          if (pages.length === PAGES.length) {
            resolve({ pages, requests, stopped: null });
          }
        },
        // A tab that closes during the upload sent no report, which the run then reports as missing.
        () => {},
      );
      return;
    }
    if (url.pathname === "/") {
      response
        .writeHead(200, {
          ...headers,
          "content-type": "text/html",
          "content-security-policy": CSP[policy("page")],
        })
        .end(html);
      return;
    }
    const body = modules.get(url.pathname);
    if (body === undefined) {
      response.writeHead(404, headers).end();
      return;
    }
    response
      .writeHead(200, {
        ...headers,
        "content-type": "text/javascript",
        ...(workerScripts.has(url.pathname)
          ? { "content-security-policy": CSP[policy("csp")] }
          : {}),
      })
      .end(body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the server has no port");
  }

  let close = async () => {};
  try {
    if (startupMs !== null) {
      expectRequestWithin(startupMs);
    }
    close = open(`http://127.0.0.1:${address.port}${pageUrl(0)}`);
    return await promise;
  } finally {
    clearTimeout(silence);
    try {
      await close();
    } catch (error) {
      console.error(`the browser did not close cleanly: ${String(error)}`);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }
}
