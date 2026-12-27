// Runs the real-browser command against the packed tarball, with Playwright Chromium in place of
// the person who opens the printed URL. Real browsers are left to docs/browser-testing.md.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";

import { chromium } from "playwright";
import { afterAll, expect, inject, test } from "vitest";

import { mldsaWasmBase64 } from "../../src/generated/mldsa-wasm.ts";

const root = join(import.meta.dirname, "..", "..");
const out = mkdtempSync(join(tmpdir(), "ml-dsa-browser-"));
afterAll(() => rmSync(out, { recursive: true, force: true }));

test("serves the procedure, records the outcomes and decoded size, and exits cleanly", async () => {
  // CI and release runs install the prebuilt tarball that ML_DSA_TARBALL names. Otherwise the global
  // setup packs one next to the consumer project.
  const work = join(inject("consumerDir"), "..");
  const tarball =
    process.env["ML_DSA_TARBALL"] ??
    join(work, readdirSync(work).find((name) => name.endsWith(".tgz")) ?? "");
  const child = spawn(
    process.execPath,
    [
      "scripts/browser/main.ts",
      "--serve",
      "Example Browser 1.0",
      "--tarball",
      tarball,
      "--out",
      out,
    ],
    { cwd: root, stdio: ["ignore", "pipe", "inherit"] },
  );
  const exited = once(child, "exit");
  try {
    const stdout = text(child.stdout);
    const [line] = await Promise.race([
      once(child.stdout, "data"),
      exited.then(() => {
        throw new Error("the command exited before it served the page");
      }),
    ]);
    const url = /http:\/\/127\.0\.0\.1:\d+\/\S*/.exec(String(line))?.[0] ?? "";

    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.goto(url);
      const [code] = await exited;
      expect(code).toBe(0);
      expect(await page.textContent("body")).toBe("Done. You can close this tab.");
    } finally {
      await browser.close();
    }
    expect(await stdout).toContain(
      "Example Browser 1.0:\n  main thread, permitting policy: passed",
    );
  } finally {
    child.kill();
  }

  const [file, ...others] = readdirSync(out);
  expect(others).toEqual([]);
  // The UTC time of the run, so that a second run on the same day keeps the first file.
  expect(file).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z-example-browser-1-0\.json$/);
  const evidence = JSON.parse(readFileSync(join(out, file ?? ""), "utf8"));
  expect(evidence).toMatchObject({
    browser: { label: "Example Browser 1.0", userAgent: expect.stringContaining("Chrome/") },
    package: {
      tarball: expect.stringMatching(/\.tgz$/),
      sha256: createHash("sha256").update(readFileSync(tarball)).digest("hex"),
    },
    wasmBytes: [Buffer.from(mldsaWasmBase64, "base64").length],
    problems: [],
  });
  expect(evidence).toMatchObject({
    pages: [
      { page: "permitting", workers: "blocking" },
      { page: "blocking", workers: "permitting" },
    ],
  });
}, 30_000);
