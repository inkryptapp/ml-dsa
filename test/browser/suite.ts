// Runs the browser procedure of scripts/browser in one Playwright engine and checks every context
// under both policies. The pages statically import the module of the installed package.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { Browser, BrowserType } from "playwright";
import { afterAll, beforeAll, expect, inject, test } from "vitest";

import type { Open } from "../../scripts/benchmark/server.ts";
import { CONTEXTS, POLICIES } from "../../scripts/browser/model.ts";
import { findProblems, summarize, unexpectedRequests } from "../../scripts/browser/report.ts";
import { type Collected, type Site, collectReports } from "../../scripts/browser/server.ts";

/** The module that the installed package ships. */
export const installedModule = () => readFileSync(fileURLToPath(inject("entryUrl")));

/** Opens each URL in a new page of `browser` and logs what the page throws. */
export function openIn(browser: Browser): Open {
  return (url) => {
    const page = browser.newPage().then(async (opened) => {
      opened.on("pageerror", (error) => console.error(error));
      await opened.goto(url);
      return opened;
    });
    page.catch((error: unknown) => console.error(error));
    // A page that failed to open has nothing to close, and its error is already logged.
    return async () => {
      await (await page.catch(() => undefined))?.close();
    };
  };
}

/** Launches the engine, runs the procedure on `site` and closes the engine again. */
export async function collectIn(
  type: BrowserType,
  site: Site,
): Promise<{ label: string; collected: Collected }> {
  const browser = await type.launch();
  try {
    const label = `Playwright ${type.name()} ${browser.version()}`;
    return { label, collected: await collectReports(site, openIn(browser)) };
  } finally {
    await browser.close();
  }
}

/** Registers the checks of one engine. */
export function testEngine(type: BrowserType): void {
  let run: Awaited<ReturnType<typeof collectIn>> | undefined;
  // Longer than a run with stalled workers and than the server's wait after the last request.
  beforeAll(async () => {
    run = await collectIn(type, { packageModule: installedModule() });
  }, 120_000);
  afterAll(() => {
    if (run !== undefined) {
      console.log(summarize(run.label, run.collected).join("\n"));
    }
  });
  const collected = () => {
    if (run === undefined) {
      throw new Error("the procedure did not run");
    }
    return run.collected;
  };

  test.for(CONTEXTS.flatMap((context) => POLICIES.map((policy) => [context, policy] as const)))(
    "%s under a %s policy",
    ([context, policy]) => {
      const reported = collected()
        .pages.flatMap(({ contexts }) => contexts)
        .some((report) => report.context === context && report.policy === policy);
      expect(reported).toBe(true);
      const problems = findProblems(collected().pages).filter(
        (finding) => finding.context === context && finding.policy === policy,
      );
      expect(problems.map(({ problem }) => problem)).toEqual([]);
    },
  );

  test("fetches nothing but the pages, their scripts and the package module", () => {
    expect(unexpectedRequests(collected().requests)).toEqual([]);
  });
}
