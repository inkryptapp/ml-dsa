import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { firefox, webkit } from "playwright";
import { describe, expect, it } from "vitest";

import { loadPinnedInventory } from "../inventory/inventory.ts";
import { formatLocation } from "../inventory/model.ts";
import { INSTALLED_TARBALL_TEST, suiteProblems } from "../../scripts/release/checks.ts";
import { type Fixture, TESTS, createFixture } from "./harness.ts";

// The check jobs install all three engines. Elsewhere only Chromium may be present.
const enginesInstalled = [firefox, webkit].every((engine) => existsSync(engine.executablePath()));

/** The check that runs on this Node.js version. */
const CHECK = process.version.startsWith("v22.") ? "test-node-22" : "test-node-lts";
/** False on a version that no check accepts, such as Node.js 24, where contributors may work. */
const runtimeAccepted = suiteProblems(CHECK, process.version, []).length === 0;

const ACVP = "test/conformance/acvp.test.ts";
const WYCHEPROOF = "test/conformance/wycheproof.test.ts";

/** The test files behind the required checks of spec #21, Testing Decision 6. */
const REQUIRED = [
  ACVP,
  WYCHEPROOF,
  "test/conformance/rfc10073.test.ts",
  "test/package/consumer.test.ts",
  "test/package/distribution.test.ts",
  "test/package/keygen.test.ts",
  "test/package/lifecycle.test.ts",
  "test/package/sign-lifecycle.test.ts",
  "test/package/sign-validation.test.ts",
  "test/package/sign.test.ts",
  "test/package/surface.test.ts",
  "test/package/validation.test.ts",
  "test/package/verify-lifecycle.test.ts",
  "test/package/verify-limits.test.ts",
  "test/package/verify-validation.test.ts",
  "test/package/verify.test.ts",
  "test/package/worker.test.ts",
  "test/interop/node.test.ts",
  "test/interop/chromium.test.ts",
  "test/browser/chromium.test.ts",
  "test/browser/firefox.test.ts",
  "test/browser/webkit.test.ts",
  "test/release/installed.test.ts",
];

const ACVP_VERIFIED = "verifies every generated pure signature publicly";
const WYCHEPROOF_VERIFIED = "publicly verifies all 233 generated pure signatures";

const vectors = loadPinnedInventory().applicable.map(({ location }) => ({
  file: location.source === "ACVP" ? ACVP : WYCHEPROOF,
  title: formatLocation(location),
}));

/** The number of tests that spec #21 fixes for some files, with their fixture and setup tests. */
const COUNTS = new Map([
  ["test/conformance/rfc10073.test.ts", 22],
  ["test/interop/node.test.ts", 10],
  ["test/interop/chromium.test.ts", 9],
  ["test/browser/chromium.test.ts", 9],
  ["test/browser/firefox.test.ts", 9],
  ["test/browser/webkit.test.ts", 9],
]);

interface TestResult {
  file: string;
  title: string;
  status: string;
  ancestorTitles?: string[];
}

/** The results of a run that passed everything. */
const COMPLETE: readonly TestResult[] = [
  ...REQUIRED.flatMap((file) =>
    Array.from({ length: COUNTS.get(file) ?? 1 }, (_, index) => ({
      file,
      title: file === "test/release/installed.test.ts" ? INSTALLED_TARBALL_TEST : `works ${index}`,
      ancestorTitles:
        file === "test/interop/node.test.ts" ? [`Node.js ${process.versions.node}`] : [],
    })),
  ),
  { file: ACVP, title: ACVP_VERIFIED },
  { file: WYCHEPROOF, title: WYCHEPROOF_VERIFIED },
  ...vectors,
].map((test) => ({ ...test, status: "passed" }));

/** Runs the evidence script on a Vitest JSON report of `results`, in which `failedFile` failed. */
function record(
  fixture: Fixture,
  results: readonly TestResult[],
  success = true,
  failedFile?: string,
) {
  const testResults = [...new Set(results.map(({ file }) => file))].map((file) => {
    const assertionResults = results.filter((test) => test.file === file);
    const failed =
      file === failedFile || assertionResults.some(({ status }) => status === "failed");
    return {
      name: join("/work/ml-dsa", file),
      status: failed ? "failed" : "passed",
      assertionResults,
    };
  });
  const report = join(fixture.dir, "vitest.json");
  writeFileSync(report, JSON.stringify({ success, testResults }));
  return fixture.run("evidence.ts", [
    CHECK,
    join(fixture.dir, "out"),
    "--tarball",
    fixture.tarball,
    "--report",
    report,
  ]);
}

function expectRefusal(results: readonly TestResult[], reason: string, success = true): void {
  const fixture = createFixture();

  const result = record(fixture, results, success);

  expect(result.status).toBe(1);
  expect(result.stderr).toContain(reason);
  expect(existsSync(join(fixture.dir, "out", `${CHECK}.json`))).toBe(false);
}

/** Replaces the status of one test. */
const withStatus = (title: string, status: string) =>
  COMPLETE.map((test) => (test.title === title ? { ...test, status } : test));

// The fake npm is a Unix shebang script found through PATH; the check jobs run on Ubuntu.
describe.skipIf(process.platform === "win32")("evidence from a required check", () => {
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

  it("records the tarball that the WebAssembly check compared", () => {
    const fixture = createFixture();
    const out = join(fixture.dir, "out");

    const result = fixture.run("evidence.ts", ["wasm", out, "--tarball", fixture.tarball]);

    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(out, "wasm.json"), "utf8"))).toEqual({
      check: "wasm",
      node: process.version,
      tarballSha256: fixture.sha256,
    });
  });

  it.runIf(enginesInstalled && runtimeAccepted)(
    "records the tested tarball, the browser engines and the vectors by boundary and set",
    () => {
      const fixture = createFixture();
      // Playwright finds its browsers under the real home directory.
      fixture.env["HOME"] = process.env["HOME"] ?? "";
      const macOnly = { file: "test/browser/browsers.test.ts", title: "labels Chrome" };

      const result = record(fixture, [...COMPLETE, { ...macOnly, status: "skipped" }]);

      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(readFileSync(join(fixture.dir, "out", `${CHECK}.json`), "utf8"))).toEqual({
        check: CHECK,
        node: process.version,
        tarballSha256: fixture.sha256,
        browsers: {
          chromium: expect.stringMatching(/^\d+\./),
          firefox: expect.stringMatching(/^\d+\./),
          webkit: expect.stringMatching(/^\d+\./),
        },
        tests: {
          passed: COMPLETE.length,
          skipped: ["test/browser/browsers.test.ts: labels Chrome"],
          vectors: TESTS.vectors,
        },
      });
    },
    // Launching three browsers takes several seconds while the rest of the suite runs.
    60_000,
  );

  it("refuses a run that Vitest reports as failed", () => {
    expectRefusal(COMPLETE, "Vitest did not report a successful run", false);
  });

  it.each(REQUIRED)("refuses a run without %s", (missing) => {
    expectRefusal(
      COMPLETE.filter(({ file }) => file !== missing),
      `${missing} did not pass`,
    );
  });

  it.each([...COUNTS])("refuses %s with fewer or more than its %i tests", (file, count) => {
    const first = COMPLETE.find((test) => test.file === file);
    const fewer = COMPLETE.filter((test) => test !== first);
    const more = [...COMPLETE, { file, title: "another", status: "passed" }];

    expectRefusal(fewer, `${file} ran ${count - 1} tests, not ${count}`);
    expectRefusal(more, `${file} ran ${count + 1} tests, not ${count}`);
  });

  it("refuses the report of a run on another Node.js version", () => {
    expectRefusal(
      COMPLETE.map((test) =>
        test.file === "test/interop/node.test.ts"
          ? { ...test, ancestorTitles: ["Node.js 20.0.0"] }
          : test,
      ),
      `The suite ran on Node.js 20.0.0, not Node.js ${process.versions.node}`,
    );
  });

  it("refuses a report that does not show its Node.js version", () => {
    expectRefusal(
      COMPLETE.map((test) => ({ ...test, ancestorTitles: [] })),
      `The suite ran on an unknown version, not Node.js ${process.versions.node}`,
    );
  });

  it("refuses a required file whose tests were all skipped", () => {
    const file = "test/browser/webkit.test.ts";

    expectRefusal(
      COMPLETE.map((test) => (test.file === file ? { ...test, status: "skipped" } : test)),
      `${file} did not pass`,
    );
  });

  it.each([INSTALLED_TARBALL_TEST, ACVP_VERIFIED, WYCHEPROOF_VERIFIED])(
    "refuses a run without the test %j",
    (title) => {
      const others = COMPLETE.filter((test) => test.title !== title);
      const file = COMPLETE.find((test) => test.title === title)?.file ?? "";

      expectRefusal([...others, { file, title: "other", status: "passed" }], `"${title}" in`);
    },
  );

  describe("of the pinned vectors", () => {
    const [acvp = { file: "", title: "" }] = vectors;
    const wycheproof = vectors.at(-1) ?? acvp;

    it.each([acvp, wycheproof])("names the omitted $title", ({ title }) => {
      expectRefusal(
        COMPLETE.filter((test) => test.title !== title),
        `Vector not run: ${title}`,
      );
    });

    it("names one that ran twice", () => {
      expectRefusal(
        [...COMPLETE, { ...acvp, status: "passed" }],
        `Vector run 2 times: ${acvp.title}`,
      );
    });

    it("names one that the pinned inventory does not hold", () => {
      const title = acvp.title.replace(/tcId \d+$/, "tcId 99999");

      expectRefusal(
        [...COMPLETE, { file: ACVP, title, status: "passed" }],
        `Unexpected vector test in ${ACVP}: ${title}`,
      );
    });

    it("does not accept one that another test file reports", () => {
      const file = "test/inventory/inventory.test.ts";
      const moved = COMPLETE.map((test) => (test.title === acvp.title ? { ...test, file } : test));

      expectRefusal(moved, `Vector not run: ${acvp.title}`);
    });

    it.each(["failed", "skipped", "pending"])("names one that %s", (status) => {
      expectRefusal(withStatus(acvp.title, status), `Vector ${status}: ${acvp.title}`);
    });
  });

  it("refuses a required file that failed outside its tests", () => {
    const fixture = createFixture();

    const result = record(fixture, COMPLETE, true, "test/browser/webkit.test.ts");

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("test/browser/webkit.test.ts failed");
  });

  it("refuses a repeated test in place of another one", () => {
    const file = "test/interop/chromium.test.ts";
    const repeated = COMPLETE.map((test) =>
      test.file === file && test.title === "works 1" ? { ...test, title: "works 0" } : test,
    );

    expectRefusal(repeated, `${file} ran "works 0" more than once`);
  });

  it("names a failed test as failed, not as skipped", () => {
    const failed = { file: "test/package/worker.test.ts", title: "a worker", status: "failed" };

    expectRefusal([...COMPLETE, failed], "Failed: test/package/worker.test.ts: a worker", false);
  });

  it("refuses an undocumented skip", () => {
    const skipped = { file: "test/package/worker.test.ts", title: "a worker", status: "skipped" };

    expectRefusal(
      [...COMPLETE, skipped],
      `The ${CHECK} check skipped test/package/worker.test.ts: a worker`,
    );
  });

  it.each([
    ["wasm", []],
    [CHECK, []],
    [CHECK, ["--tarball", "a.tgz"]],
    ["quality", ["--tarball", "a.tgz"]],
    ["wasm", ["--tarball", "a.tgz", "--report", "vitest.json"]],
  ])("refuses %s with the arguments %j", (check, args) => {
    const fixture = createFixture();

    const result = fixture.run("evidence.ts", [check, join(fixture.dir, "out"), ...args]);

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(new RegExp(`${check} (needs|takes no) --`));
  });

  it("refuses an unknown check", () => {
    const fixture = createFixture();

    const result = fixture.run("evidence.ts", ["benchmark", join(fixture.dir, "out")]);

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/benchmark is not a required check/);
  });
});
