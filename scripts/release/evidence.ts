// Records the evidence of one passed check for the merge gate and the staging job.
//
//   node scripts/release/evidence.ts quality <out-dir>
//   node scripts/release/evidence.ts wasm <out-dir> --tarball <path>
//   node scripts/release/evidence.ts test-node-<22|lts> <out-dir> --tarball <path> --report <path>
//
// Writes <out-dir>/<check>.json with the Node.js version, the SHA-256 of the tested tarball and,
// for a check that runs the suite, the browser engine versions and test results. The report is the
// Vitest JSON report of that run. It must show every required test and every pinned vector passed,
// no undocumented skip and the Node.js version that runs this script. .github/workflows/checks.yml
// runs this in each check before it uploads the evidence, and also after a failed suite, to name
// what is missing from its report.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import {
  CHECK_NAMES,
  type CheckEvidence,
  REQUIRED_CHECKS,
  readSuite,
  suiteProblems,
} from "./checks.ts";
import { Stop, digests, main, parseJson } from "./release.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { tarball: { type: "string" }, report: { type: "string" } },
});
const [name = "", out = ""] = positionals;

/** Returns the option's value if the check needs it, and stops if it is missing or not needed. */
function option(key: "tarball" | "report", needed: boolean): string | undefined {
  const value = values[key];
  if (needed !== (value !== undefined)) {
    throw new Stop([`${name} ${needed ? "needs" : "takes no"} --${key}`]);
  }
  return value;
}

await main(async () => {
  const check = CHECK_NAMES.find((known) => known === name);
  if (check === undefined) {
    throw new Stop([`${name} is not a required check`]);
  }
  const required = REQUIRED_CHECKS[check];
  const tarball = option("tarball", required.testsTarball);
  const report = option("report", required.suite !== undefined);
  const evidence: CheckEvidence = { check, node: process.version };
  if (tarball !== undefined) {
    evidence.tarballSha256 = digests(readFileSync(tarball)).sha256;
  }
  if (report !== undefined) {
    const { problems, tests } = readSuite(parseJson(readFileSync(report, "utf8")), process.version);
    problems.push(...suiteProblems(check, process.version, tests.skipped));
    if (problems.length > 0) {
      throw new Stop(problems);
    }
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
    evidence.tests = tests;
  }
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, `${check}.json`), `${JSON.stringify(evidence)}\n`);
});
