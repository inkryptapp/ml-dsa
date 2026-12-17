// Runs the checks on the main thread of a page in Playwright Chromium. The page statically imports
// the module that the installed package ships, from a loopback origin, which is a secure context.
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";
import { afterAll, inject } from "vitest";

import { EXPORT_NAMES } from "../package/load.ts";
import { testInterop } from "./suite.ts";
import type { Outcome } from "./webcrypto.ts";

const JAVASCRIPT = "text/javascript";
const FILES = new Map([
  ["/ml-dsa.js", { type: JAVASCRIPT, body: readFileSync(fileURLToPath(inject("entryUrl"))) }],
  [
    "/webcrypto.js",
    {
      type: JAVASCRIPT,
      body: stripTypeScriptTypes(readFileSync(join(import.meta.dirname, "webcrypto.ts"), "utf8")),
    },
  ],
  [
    "/",
    {
      type: "text/html",
      body: `<!doctype html>
<script type="module">
  import * as installed from "/ml-dsa.js";
  import { runCheck } from "/webcrypto.js";
  globalThis.run = (exportName, options) =>
    runCheck({ ...options, mlDsa: installed[exportName], subtle: crypto.subtle });
</script>`,
    },
  ],
]);

const server = createServer((request, response) => {
  const file = FILES.get(request.url ?? "");
  response.writeHead(file === undefined ? 404 : 200, {
    "content-type": file?.type ?? "text/plain",
  });
  response.end(file?.body);
});
server.listen(0, "127.0.0.1");
// Rejects if the server cannot bind.
await once(server, "listening");
afterAll(() => {
  server.close();
});
const address = server.address();
if (address === null || typeof address === "string") {
  throw new Error("the test server has no port");
}

const browser = await chromium.launch();
afterAll(() => browser.close());
const page = await browser.newPage();
page.on("pageerror", (error) => console.error(error));
page.on("console", (entry) => console.error(entry.text()));
await page.goto(`http://127.0.0.1:${address.port}/`);

testInterop(`Playwright Chromium ${browser.version()}`, true, (set, check, required) =>
  page.evaluate<Outcome>(
    `run(${JSON.stringify(EXPORT_NAMES[set])}, ${JSON.stringify({ set, check, required })})`,
  ),
);
