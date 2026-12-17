// Serves the page and its bundles on the loopback interface and receives what the page posts.
import { once } from "node:events";
import { readFileSync, readdirSync } from "node:fs";
import { type IncomingMessage, createServer } from "node:http";
import { join } from "node:path";
import { text } from "node:stream/consumers";

import type { BrowserResult, Plan } from "./model.ts";

/**
 * Sent with every response. Nothing is cached over HTTP. Cross-origin isolation gives the page a
 * finer clock and, in Chrome, measureUserAgentSpecificMemory().
 */
export const RESPONSE_HEADERS = {
  "cache-control": "no-store",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-embedder-policy": "require-corp",
} as const;

const HTML = `<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <title>ml-dsa benchmark</title>
  <body>Keep this window visible until it closes.</body>
  <script type="module" src="page.js"></script>
</html>
`;

/** A closed tab posts nothing. The longest silence is one workload or one memory sample. */
const SILENCE_MS = 5 * 60_000;

/** Opens the page in a browser and returns the function that closes the browser again. */
export type Open = (url: string) => () => Promise<void>;

/** Serves `site`, opens the page and resolves with the result that it posts. */
export async function collectResult(
  site: string,
  plan: Plan,
  open: Open,
  log: (line: string) => void,
): Promise<BrowserResult> {
  const files = new Map<string, readonly [type: string, body: string | Buffer]>([
    ["/", ["text/html", HTML]],
    ["/plan.json", ["application/json", JSON.stringify(plan)]],
  ]);
  for (const name of readdirSync(site)) {
    files.set(`/${name}`, ["text/javascript", readFileSync(join(site, name))]);
  }

  const { promise, resolve, reject } = deferred<BrowserResult>();
  /** Returns what to do once the page has its reply, or undefined for an unknown path. */
  const receive = async (
    path: string,
    request: IncomingMessage,
  ): Promise<(() => void) | undefined> => {
    const body = await text(request);
    switch (path) {
      case "/progress":
        return () => log(body);
      case "/result": {
        const result: BrowserResult = JSON.parse(body);
        return () => resolve(result);
      }
      case "/failure":
        return () => reject(new Error(`the page failed: ${body}`));
      default:
        return undefined;
    }
  };

  const silence = setTimeout(
    () => reject(new Error("the page went silent; was its tab closed?")),
    SILENCE_MS,
  );
  const server = createServer((request, response) => {
    silence.refresh();
    const path = request.url ?? "";
    if (request.method === "POST") {
      receive(path, request).then(
        (settle) =>
          response.writeHead(settle === undefined ? 404 : 204, RESPONSE_HEADERS).end(settle),
        reject,
      );
      return;
    }
    const file = files.get(path);
    if (file === undefined) {
      response.writeHead(404, RESPONSE_HEADERS).end();
      return;
    }
    response.writeHead(200, { ...RESPONSE_HEADERS, "content-type": file[0] }).end(file[1]);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the server has no port");
  }

  let close = async () => {};
  try {
    close = open(`http://127.0.0.1:${address.port}/`);
    return await promise;
  } finally {
    clearTimeout(silence);
    await close().catch((error: unknown) => {
      log(`the browser did not close cleanly: ${String(error)}`);
    });
    server.closeAllConnections();
    server.close();
  }
}

function deferred<Value>() {
  let resolve: (value: Value) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<Value>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}
