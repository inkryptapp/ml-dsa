// Breaks one served file at a time and checks that the procedure reports the failure where it
// happened, and never as a passing context or a blocked compilation. Tests use Playwright Chromium
// unless they name another engine. Each starts its own browser, so they run concurrently.
import { type BrowserType, chromium, firefox, webkit } from "playwright";
import { expect, test } from "vitest";

import type { Open } from "../../scripts/benchmark/server.ts";
import { CONTEXTS, POLICIES } from "../../scripts/browser/model.ts";
import { findProblems } from "../../scripts/browser/report.ts";
import { collectReports } from "../../scripts/browser/server.ts";
import { collectIn, installedModule } from "./suite.ts";

/** The first problem of each context under each policy, or "passed". */
async function firstProblems(
  replace: Readonly<Record<string, string>>,
  type: BrowserType = chromium,
) {
  const { collected } = await collectIn(type, { packageModule: installedModule(), replace });
  const findings = findProblems(collected.pages);
  return Object.fromEntries(
    CONTEXTS.flatMap((context) =>
      POLICIES.map((policy) => [
        `${context}, ${policy}`,
        findings.find((finding) => finding.context === context && finding.policy === policy)
          ?.problem ?? "passed",
      ]),
    ),
  );
}

const everywhere = (problem: unknown, workers: unknown = problem) =>
  Object.fromEntries(
    CONTEXTS.flatMap((context) =>
      POLICIES.map((policy) => [
        `${context}, ${policy}`,
        context === "main thread" ? problem : workers,
      ]),
    ),
  );

test.concurrent("reports a package that throws on evaluation as an import failure in every context", async () => {
  expect(await firstProblems({ "/ml-dsa.js": 'throw new Error("broken package");\n' })).toEqual(
    everywhere(expect.stringMatching(/^import failure: /)),
  );
}, 60_000);

test.concurrent("reports a package module that does not link as an import failure in every context", async () => {
  expect(await firstProblems({ "/ml-dsa.js": 'export * from "/missing.js";\n' })).toEqual(
    everywhere(expect.stringMatching(/^import failure: /)),
  );
}, 60_000);

// These engines send no error event for some of the workers, so the page has to time out.
test.concurrent.for([
  ["firefox", "does not link", firefox, 'export * from "/missing.js";\n'],
  ["webkit", "throws", webkit, 'throw new Error("broken package");\n'],
] as const)(
  "reports in %s that a package which %s fails to import in every context",
  { timeout: 60_000 },
  async ([, , type, module]) => {
    expect(await firstProblems({ "/ml-dsa.js": module }, type)).toEqual(
      everywhere(expect.stringMatching(/^import failure: /)),
    );
  },
);

test.concurrent("reports a worker that ran but never replies as a communication failure", async () => {
  const silent = `import { serve } from "/serve.ts";\nserve(() => new Promise(() => {}));\n`;
  expect(await firstProblems({ "/worker.js": silent })).toEqual(
    everywhere("passed", expect.stringMatching(/^communication failure: no reply within /)),
  );
}, 60_000);

test.concurrent("reports an error after the acknowledgment as a communication failure", async () => {
  const late = `import { serve } from "/serve.ts";
serve(() => new Promise(() => setTimeout(() => { throw new Error("too late"); }, 100)));
`;
  const thrown = expect.stringMatching(/^communication failure: .*too late/);
  expect(await firstProblems({ "/worker.js": late })).toEqual({
    // Only a dedicated worker reports the error to the page.
    ...everywhere("passed", expect.stringMatching(/^communication failure: no reply within /)),
    "dedicated worker, permitting": thrown,
    "dedicated worker, blocking": thrown,
  });
}, 60_000);

test.concurrent("keeps a service worker alive until it has replied", async () => {
  // Replies whether the browser still waits for the event when the reply is due.
  const worker = `import { serve } from "/serve.ts";
let waiting = false;
if ("ExtendableEvent" in globalThis) {
  const { waitUntil } = ExtendableEvent.prototype;
  ExtendableEvent.prototype.waitUntil = function (promise) {
    waiting = true;
    waitUntil.call(this, promise.finally(() => { waiting = false; }));
  };
}
serve(async () => {
  await new Promise((resolve) => setTimeout(resolve, 100));
  return waiting ? "waiting" : "not waiting";
});
`;
  const waiting = 'communication failure: unexpected reply "waiting"';
  expect(await firstProblems({ "/worker.js": worker })).toEqual({
    ...everywhere("passed", 'communication failure: unexpected reply "not waiting"'),
    "service worker, permitting": waiting,
    "service worker, blocking": waiting,
  });
}, 60_000);

test.concurrent("names the set and operation when the package lacks a parameter set", async () => {
  const lacking = {
    "/real.js": installedModule().toString(),
    "/ml-dsa.js": 'export { mlDsa44, mlDsa65 } from "/real.js";\n',
  };
  expect(await firstProblems(lacking)).toEqual(
    everywhere(expect.stringMatching(/^ML-DSA-87 lengths: threw TypeError: /)),
  );
}, 60_000);

test.concurrent("reports workers that do not start as startup failures", async () => {
  expect(await firstProblems({ "/control.js": 'throw new Error("no start");\n' })).toEqual(
    everywhere("passed", expect.stringMatching(/^startup failure: /)),
  );
}, 60_000);

const REPLIES: readonly unknown[] = [
  "hello",
  // No decoded module size.
  { secure: true, outcomes: [] },
  { secure: true, wasmBytes: 1, outcomes: [null] },
];

test.concurrent.for(REPLIES)(
  "reports the reply %j, which is not a probe, as a communication failure",
  { timeout: 60_000 },
  async (reply) => {
    const worker = `import { serve } from "/serve.ts";\nserve(() => (${JSON.stringify(reply)}));\n`;
    expect(await firstProblems({ "/worker.js": worker })).toEqual(
      everywhere("passed", `communication failure: unexpected reply ${JSON.stringify(reply)}`),
    );
  },
);

test.concurrent.for([
  ["a BigInt", "({ big: 1n })"],
  ["a cycle", "(() => { const reply = {}; reply.self = reply; return reply; })()"],
])(
  "reports a reply with %s, which JSON cannot show, as a communication failure",
  { timeout: 60_000 },
  async ([, reply]) => {
    const worker = `import { serve } from "/serve.ts";\nserve(() => ${reply});\n`;
    expect(await firstProblems({ "/worker.js": worker })).toEqual(
      everywhere("passed", "communication failure: unexpected reply [object Object]"),
    );
  },
);

/** A package module that changes the operations of every set of the real one, served next to it. */
const wrapped = (change: string) => ({
  "/real.js": installedModule().toString(),
  "/ml-dsa.js": `import * as real from "/real.js";
const change = ${change};
export const mlDsa44 = change(real.mlDsa44);
export const mlDsa65 = change(real.mlDsa65);
export const mlDsa87 = change(real.mlDsa87);
`,
});

test.concurrent("rejects a key that is not a Uint8Array, such as an empty array of the right length", async () => {
  const sparse = wrapped(`(set) => ({
  ...set,
  keygen: (seed) => (seed.length === set.seedBytes ? new Array(set.publicKeyBytes) : set.keygen(seed)),
})`);

  expect(await firstProblems(sparse)).toEqual(
    everywhere(
      expect.stringMatching(
        /^ML-DSA-44 keygen: (unexpected result|returned, not a compilation error)$/,
      ),
    ),
  );
}, 60_000);

test.concurrent("rejects a key that lacks its last byte", async () => {
  // Every byte that it has is right, so only the length shows the difference.
  const short = wrapped(`(set) => ({
  ...set,
  keygen: (seed) => (seed.length === set.seedBytes ? set.keygen(seed).subarray(0, -1) : set.keygen(seed)),
})`);

  // Under a blocking policy the real keygen throws its compilation error first.
  expect(await firstProblems(short)).toEqual(
    Object.fromEntries(
      Object.keys(everywhere(null)).map((key) => [
        key,
        key.endsWith("permitting") ? "ML-DSA-44 keygen: unexpected result" : "passed",
      ]),
    ),
  );
}, 60_000);

test.concurrent("reports a package that fetches from another origin in every context", async () => {
  const fetching = wrapped(`(set) => {
  fetch("http://localhost:9/ml-dsa.wasm").catch(() => {});
  return set;
}`);

  expect(await firstProblems(fetching)).toEqual(
    everywhere(
      expect.stringMatching(/^Content-Security-Policy violation: connect-src .*localhost:9/),
    ),
  );
}, 60_000);

test.concurrent("rejects verification results other than true and false", async () => {
  const numbers = wrapped(
    "(set) => ({ ...set, verify: (options) => Number(set.verify(options)) })",
  );

  expect(await firstProblems(numbers)).toEqual(
    everywhere("ML-DSA-44 short signature: unexpected result"),
  );
}, 60_000);

test.concurrent("rejects an error named CompileError that WebAssembly did not throw", async () => {
  // Each valid call runs the real operation, which compiles or fails to, then throws another error.
  const named = wrapped(`(set) => {
  const fake = (operation) => (...args) => {
    try {
      operation(...args);
    } catch {}
    throw Object.assign(new Error("fake"), { name: "CompileError" });
  };
  const [keygen, sign, verify] = [fake(set.keygen), fake(set.sign), fake(set.verify)];
  return {
    ...set,
    keygen: (seed) => (seed.length === set.seedBytes ? keygen : set.keygen)(seed),
    sign,
    verify: (options) =>
      (options.signature.length === set.signatureBytes ? verify : set.verify)(options),
  };
}`);

  expect(await firstProblems(named)).toEqual(
    everywhere(expect.stringMatching(/^ML-DSA-44 keygen: threw CompileError: fake/)),
  );
}, 60_000);

test.concurrent("rejects an operation that throws undefined after another one compiled", async () => {
  const undefinedThrown = wrapped(`(set) => ({
  ...set,
  sign: () => {
    throw undefined;
  },
})`);

  expect(await firstProblems(undefinedThrown)).toEqual(
    everywhere(expect.stringMatching(/^ML-DSA-44 sign: threw undefined: undefined/)),
  );
}, 60_000);

test.concurrent("tells a second tab of a page that the server refused its report", async () => {
  const browser = await chromium.launch();
  try {
    const [first, second] = [await browser.newPage(), await browser.newPage()];
    // The second tab reports the first page only after the first tab moved on to the second page,
    // and the first tab reports the second page only after the second tab shows the refusal.
    await second.route("**/report", async (route) => {
      await first.waitForURL(/page=blocking/);
      await route.continue();
    });
    await first.route("**/report", async (route) => {
      if (route.request().postData()?.includes('"page":"blocking"') === true) {
        await second.waitForFunction('document.body.textContent.includes("refused")');
      }
      await route.continue();
    });
    const open: Open = (url) => {
      void first.goto(url);
      void second.goto(url);
      return async () => {};
    };

    expect((await collectReports({ packageModule: installedModule() }, open)).pages).toHaveLength(
      2,
    );
    expect(await second.textContent("body")).toContain("refused");
  } finally {
    await browser.close();
  }
}, 60_000);

test.concurrent("reports a package with top-level await as an import failure in service workers", async () => {
  const awaiting = `${installedModule().toString()}\nawait Promise.resolve();\n`;
  const problems = await firstProblems({ "/ml-dsa.js": awaiting });

  expect(problems).toEqual({
    ...everywhere("passed"),
    "service worker, permitting": expect.stringMatching(/^import failure: /),
    "service worker, blocking": expect.stringMatching(/^import failure: /),
  });
}, 60_000);
