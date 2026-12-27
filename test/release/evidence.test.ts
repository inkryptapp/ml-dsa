import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { firefox, webkit } from "playwright";
import { describe, expect, it } from "vitest";

import { INSTALLED_TARBALL_TEST } from "../../scripts/release/release.ts";
import { type Fixture, createFixture } from "./harness.ts";

// The release test jobs install all three engines. Elsewhere only Chromium may be present.
const enginesInstalled = [firefox, webkit].every((engine) => existsSync(engine.executablePath()));

const BROWSER_TESTS = [
  "test/browser/chromium.test.ts",
  "test/interop/chromium.test.ts",
  "test/browser/firefox.test.ts",
  "test/browser/webkit.test.ts",
];

interface Report {
  success?: boolean;
  /** Status of the installed-tarball test, or undefined when the run lacks it. */
  installed?: string | undefined;
  /** Status of the single test in each browser test file the run holds. */
  browserTests?: Record<string, string>;
}

/** Writes a Vitest JSON report of a release test run, by default one that passed everything. */
function report(fixture: Fixture, options: Report = {}): string {
  const {
    success = true,
    browserTests = Object.fromEntries(BROWSER_TESTS.map((file) => [file, "passed"])),
  } = options;
  const installed = "installed" in options ? options.installed : "passed";
  const file = (name: string, title: string, status: string) => ({
    name: join("/work/ml-dsa", name),
    status: status === "failed" ? "failed" : "passed",
    assertionResults: [{ title, status }],
  });
  const testResults = Object.entries(browserTests).map(([name, status]) =>
    file(name, "known answers", status),
  );
  if (installed !== undefined) {
    testResults.push(file("test/release/installed.test.ts", INSTALLED_TARBALL_TEST, installed));
  }
  const path = join(fixture.dir, "vitest.json");
  writeFileSync(path, JSON.stringify({ success, testResults }));
  return path;
}

function record(fixture: Fixture, reportPath: string) {
  return fixture.run("evidence.ts", [
    "test-node-22",
    join(fixture.dir, "out"),
    "--tarball",
    fixture.tarball,
    "--report",
    reportPath,
  ]);
}

// The fake npm is a Unix shebang script found through PATH; the release workflow runs on Ubuntu.
describe.skipIf(process.platform === "win32")("evidence from a release check", () => {
  it("records the runtime of a check that does not test the tarball", () => {
    const fixture = createFixture();
    const out = join(fixture.dir, "out");

    const result = fixture.run("evidence.ts", ["quality", out]);

    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(out, "quality.json"), "utf8"))).toEqual({
      check: "quality",
      node: process.version,
    });
  });

  it.runIf(enginesInstalled)(
    "records the tested tarball's digest and the version of each browser engine",
    () => {
      const fixture = createFixture();
      // Playwright finds its browsers under the real home directory.
      fixture.env["HOME"] = process.env["HOME"] ?? "";

      const result = record(fixture, report(fixture));

      expect(result.status, result.stderr).toBe(0);
      expect(
        JSON.parse(readFileSync(join(fixture.dir, "out", "test-node-22.json"), "utf8")),
      ).toEqual({
        check: "test-node-22",
        node: process.version,
        tarballSha256: fixture.sha256,
        browsers: {
          chromium: expect.stringMatching(/^\d+\./),
          firefox: expect.stringMatching(/^\d+\./),
          webkit: expect.stringMatching(/^\d+\./),
        },
      });
    },
    // Launching three browsers takes several seconds while the rest of the suite runs.
    60_000,
  );

  it.each([
    ["skipped", { installed: "skipped" }],
    ["absent", { installed: undefined }],
    ["passed in a failed run", { success: false }],
  ])("refuses when the installed-tarball test is %s", (_, options) => {
    const fixture = createFixture();

    const result = record(fixture, report(fixture, options));

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/did not prove that it installed the release tarball/);
    expect(existsSync(join(fixture.dir, "out", "test-node-22.json"))).toBe(false);
  });

  it.each(BROWSER_TESTS.map((missing) => [missing]))(
    "refuses to record a browser engine when %s did not run",
    (missing) => {
      const fixture = createFixture();
      const browserTests = Object.fromEntries(
        BROWSER_TESTS.filter((file) => file !== missing).map((file) => [file, "passed"]),
      );

      const result = record(fixture, report(fixture, { browserTests }));

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`did not pass ${missing}`);
      expect(existsSync(join(fixture.dir, "out", "test-node-22.json"))).toBe(false);
    },
  );

  it("refuses to record a browser engine whose tests were all skipped", () => {
    const fixture = createFixture();
    const browserTests = Object.fromEntries(BROWSER_TESTS.map((file) => [file, "passed"]));
    browserTests["test/browser/webkit.test.ts"] = "skipped";

    const result = record(fixture, report(fixture, { browserTests }));

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("did not pass test/browser/webkit.test.ts");
  });

  it("refuses a check that tests the tarball without naming it and its report", () => {
    const fixture = createFixture();

    const result = fixture.run("evidence.ts", ["test-node-lts", join(fixture.dir, "out")]);

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/test-node-lts tests the release tarball/);
  });

  it("refuses an unknown check", () => {
    const fixture = createFixture();

    const result = fixture.run("evidence.ts", ["benchmark", join(fixture.dir, "out")]);

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/benchmark is not a required release check/);
  });
});
