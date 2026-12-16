import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, expect, test } from "vitest";

import { FULL_SETTINGS } from "../../scripts/benchmark/model.ts";
import { createPlan } from "../../scripts/benchmark/plan.ts";
import { type Open, collectResult } from "../../scripts/benchmark/server.ts";

const { plan } = createPlan(FULL_SETTINGS);
let site: string;
beforeAll(() => {
  site = join(mkdtempSync(join(tmpdir(), "ml-dsa-benchmark-")), "site");
  mkdirSync(site);
});
afterAll(() => rmSync(join(site, ".."), { recursive: true, force: true }));

test("acknowledges and keeps a result although the browser does not close cleanly", async () => {
  const lines: string[] = [];
  let reply: Promise<Response> | undefined;
  const open: Open = (url) => {
    reply = fetch(new URL("result", url), { method: "POST", body: '{ "userAgent": "Example" }' });
    return () => Promise.reject(new Error("profile in use"));
  };

  expect(await collectResult(site, plan, open, (line) => lines.push(line))).toEqual({
    userAgent: "Example",
  });
  expect((await reply)?.status).toBe(204);
  expect(lines).toEqual([expect.stringContaining("profile in use")]);
});

test("stops the server if the browser does not open", async () => {
  let served = "";
  const open: Open = (url) => {
    served = url;
    throw new Error("no such application");
  };

  await expect(collectResult(site, plan, open, () => {})).rejects.toThrow("no such application");
  await expect(fetch(served)).rejects.toThrow();
});
