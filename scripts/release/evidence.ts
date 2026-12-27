// Records the evidence of one passed release check for the staging job.
//
//   node scripts/release/evidence.ts <check> <out-dir> [--tarball <path> --report <vitest.json>]
//
// Writes <out-dir>/<check>.json with the Node.js version. A check that tests the release tarball
// also names the tarball and the Vitest JSON report of its run. The report must show a passed run
// in which the installed-tarball test passed, which proves the suite tested exactly that file, and
// in which the package's browser test files passed for each Playwright engine. The evidence then
// holds the tarball's SHA-256 and the version of each engine. The release workflow runs this as
// the last step of each check job.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import {
  type CheckEvidence,
  INSTALLED_TARBALL_TEST,
  REQUIRED_CHECKS,
  Stop,
  digests,
  get,
  main,
  parseJson,
} from "./release.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { tarball: { type: "string" }, report: { type: "string" } },
});
const [check = "", out = ""] = positionals;

/** Test files that must pass in a release run before the evidence names each browser engine. */
const ENGINE_TESTS = {
  chromium: ["test/browser/chromium.test.ts", "test/interop/chromium.test.ts"],
  firefox: ["test/browser/firefox.test.ts"],
  webkit: ["test/browser/webkit.test.ts"],
};

/** Lists why the Vitest report does not prove the tarball was tested in every engine. */
function gaps(report: unknown): string[] {
  const results = get(report, "testResults");
  const files: unknown[] = Array.isArray(results) ? results : [];
  const statuses = (file: unknown): unknown[] => {
    const assertions = get(file, "assertionResults");
    return Array.isArray(assertions) ? assertions.map((test: unknown) => get(test, "status")) : [];
  };
  const installed = files.some((file) => {
    const assertions = get(file, "assertionResults");
    return (
      Array.isArray(assertions) &&
      assertions.some(
        (test: unknown) =>
          get(test, "title") === INSTALLED_TARBALL_TEST && get(test, "status") === "passed",
      )
    );
  });
  // A file counts when it ran some test, passed them all and its run as a whole passed.
  const passed = (path: string) =>
    files.some(
      (file) =>
        String(get(file, "name")).replaceAll("\\", "/").endsWith(`/${path}`) &&
        get(file, "status") === "passed" &&
        statuses(file).includes("passed") &&
        !statuses(file).includes("failed"),
    );
  return [
    ...(get(report, "success") === true && installed
      ? []
      : [`The ${check} run did not prove that it installed the release tarball`]),
    ...Object.entries(ENGINE_TESTS).flatMap(([engine, paths]) =>
      paths
        .filter((path) => !passed(path))
        .map((path) => `The ${check} run did not pass ${path}, so it did not test ${engine}`),
    ),
  ];
}

await main(async () => {
  const required = REQUIRED_CHECKS[check];
  if (required === undefined) {
    throw new Stop([`${check} is not a required release check`]);
  }
  const { tarball, report } = values;
  const evidence: CheckEvidence = { check, node: process.version };
  if (required.testsTarball) {
    if (tarball === undefined || report === undefined) {
      throw new Stop([`${check} tests the release tarball: name it with --tarball and --report`]);
    }
    const reasons = gaps(parseJson(readFileSync(report, "utf8")));
    if (reasons.length > 0) {
      throw new Stop(reasons);
    }
    evidence.tarballSha256 = digests(readFileSync(tarball)).sha256;
    const { chromium, firefox, webkit } = await import("playwright");
    const version = async (engine: typeof chromium) => {
      const browser = await engine.launch();
      const result = browser.version();
      await browser.close();
      return result;
    };
    evidence.browsers = {
      chromium: await version(chromium),
      firefox: await version(firefox),
      webkit: await version(webkit),
    };
  } else if (tarball !== undefined || report !== undefined) {
    throw new Stop([`${check} does not test the release tarball`]);
  }
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, `${check}.json`), `${JSON.stringify(evidence)}\n`);
});
