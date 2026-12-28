// The checks that a merge and a release both require, and the evidence each of them leaves.
// .github/workflows/checks.yml runs them. The merge gate, the staging job and the verification of a
// stage and of its publication all judge their evidence with these rules.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  EXPECTED_COUNTS,
  type InventoryCounts,
  countInventory,
  loadPinnedInventory,
} from "../../test/inventory/inventory.ts";
import { formatLocation } from "../../test/inventory/model.ts";
import { Stop, get, parseJson } from "./release.ts";

/**
 * First Node.js major version that must support native ML-DSA. `test-node-lts` accepts it and any
 * later line, so a new LTS line does not change it.
 */
export const NATIVE_ML_DSA_NODE = 26;

export const CHECK_NAMES = ["quality", "wasm", "test-node-22", "test-node-lts"] as const;
export type CheckName = (typeof CHECK_NAMES)[number];

interface RequiredCheck {
  /** Whether the check tests the package tarball, and so names its digest. */
  readonly testsTarball: boolean;
  /** Set for a check that runs the full Vitest suite. */
  readonly suite?: {
    /** Node.js major version the check must run on, or the first one with `orLater`. */
    readonly nodeMajor: number;
    readonly orLater?: boolean;
    /** Tests, as `<file>: <title>`, that may be skipped. */
    readonly skips: readonly RegExp[];
  };
}

/** Tests of the maintainer's command for real browsers, which starts macOS applications. */
const MAC_ONLY = /^test\/browser\/browsers\.test\.ts: /;
/** Checks of native ML-DSA, which Node.js 22 lacks. */
const NATIVE_WEBCRYPTO = /^test\/interop\/node\.test\.ts: ML-DSA-/;

export const REQUIRED_CHECKS: Readonly<Record<CheckName, RequiredCheck>> = {
  quality: { testsTarball: false },
  wasm: { testsTarball: true },
  "test-node-22": {
    testsTarball: true,
    suite: { nodeMajor: 22, skips: [MAC_ONLY, NATIVE_WEBCRYPTO] },
  },
  "test-node-lts": {
    testsTarball: true,
    suite: { nodeMajor: NATIVE_ML_DSA_NODE, orLater: true, skips: [MAC_ONLY] },
  },
};

const NODE_INTEROP = "test/interop/node.test.ts";

/** The test file that checks the records of each vector source. */
const VECTOR_FILES = {
  ACVP: "test/conformance/acvp.test.ts",
  Wycheproof: "test/conformance/wycheproof.test.ts",
} as const;

/** Files whose number of tests spec #21 fixes. Other tests in the file count too. */
const TEST_COUNTS: Readonly<Record<string, number>> = {
  // Two examples with nine controls each, the fixture digest and the derived public key.
  "test/conformance/rfc10073.test.ts": 2 * (1 + 9) + 2,
  // Three operations on three parameter sets and, for Node.js, the tested LTS line.
  [NODE_INTEROP]: 3 * 3 + 1,
  "test/interop/chromium.test.ts": 3 * 3,
  // Four contexts under two policies and the requests of the whole run.
  "test/browser/chromium.test.ts": 4 * 2 + 1,
  "test/browser/firefox.test.ts": 4 * 2 + 1,
  "test/browser/webkit.test.ts": 4 * 2 + 1,
};

/** Test files behind the required checks of spec #21, Testing Decision 6. */
const REQUIRED_FILES = [
  ...Object.keys(TEST_COUNTS),
  ...Object.values(VECTOR_FILES),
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
  "test/release/installed.test.ts",
];

/** Title of the test that proves the suite installed exactly the tarball under test. */
export const INSTALLED_TARBALL_TEST =
  "the installed package holds exactly the files and bytes of the release tarball";

/** Single tests that prove something no other result shows. */
const REQUIRED_TESTS = [
  ["test/release/installed.test.ts", INSTALLED_TARBALL_TEST],
  // Public verification of the 270 ACVP and 233 Wycheproof signatures that the suite generates.
  [VECTOR_FILES.ACVP, "verifies every generated pure signature publicly"],
  [VECTOR_FILES.Wycheproof, "publicly verifies all 233 generated pure signatures"],
] as const;

/** Fewest tests of a complete run: every vector, every fixed count and one per other file. */
const MINIMUM_TESTS =
  [
    ...Object.values(EXPECTED_COUNTS.byBoundary).flatMap((bySet) => Object.values(bySet)),
    ...Object.values(TEST_COUNTS),
  ].reduce((total, count) => total + count, 0) +
  REQUIRED_FILES.length -
  Object.keys(TEST_COUNTS).length;

export const ENGINES = ["chromium", "firefox", "webkit"] as const;
/** Versions of the Playwright browser engines a check ran. */
export type Browsers = Record<(typeof ENGINES)[number], string>;

export interface SuiteResults {
  passed: number;
  /** Every test that did not run, as `<file>: <title>`. */
  skipped: string[];
  /** Pinned vectors whose complete expected answer was checked. */
  vectors: InventoryCounts["byBoundary"];
}

/** What a required check reports about itself after it passed. */
export interface CheckEvidence {
  check: CheckName;
  node: string;
  tarballSha256?: string;
  browsers?: Browsers;
  tests?: SuiteResults;
}

/**
 * Compares a Vitest JSON report with the required tests, the Node.js version it should come from
 * and, record by record, the pinned vectors. Each vector test has the record's full identity as its
 * title and passes only at the record's boundary.
 */
export function readSuite(
  report: unknown,
  node: string,
): { problems: string[]; tests: SuiteResults } {
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const files = list(get(report, "testResults")).map((result) => {
    const name = String(get(result, "name")).replaceAll("\\", "/");
    return { file: name.slice(name.lastIndexOf("/test/") + 1), result };
  });
  const tests = files.flatMap(({ file, result }) =>
    list(get(result, "assertionResults")).map((test) => ({
      file,
      title: String(get(test, "title")),
      status: String(get(test, "status")),
      groups: list(get(test, "ancestorTitles")).map(String),
    })),
  );
  const passed = tests.filter(({ status }) => status === "passed");
  const problems: string[] = [];
  if (get(report, "success") !== true) {
    problems.push("Vitest did not report a successful run");
  }
  // A file can fail outside its tests, for example in a hook.
  for (const { file, result } of files) {
    if (get(result, "status") !== "passed") {
      problems.push(`${file} failed`);
    }
  }
  for (const required of REQUIRED_FILES) {
    if (!passed.some(({ file }) => file === required)) {
      problems.push(`${required} did not pass`);
    }
  }
  // Skips count here because suiteProblems judges them.
  const ran = tests.filter(({ status }) => status === "passed" || status === "skipped");
  for (const [required, expected] of Object.entries(TEST_COUNTS)) {
    const names = ran
      .filter(({ file }) => file === required)
      .map(({ groups, title }) => [...groups, title].join(" > "));
    if (names.length !== expected) {
      problems.push(`${required} ran ${names.length} tests, not ${expected}`);
    }
    const repeated = names.find((name, index) => names.indexOf(name) !== index);
    if (repeated !== undefined) {
      problems.push(`${required} ran "${repeated}" more than once`);
    }
  }
  // The native checks name the runtime of the suite, which can differ from the one that reads the
  // report. `node` has the form of process.version.
  const expectedRuntime = `Node.js ${node.slice(1)}`;
  const runtimes = new Set(
    tests
      .filter(({ file }) => file === NODE_INTEROP)
      .flatMap(({ groups }) => groups.filter((group) => group.startsWith("Node.js "))),
  );
  if (runtimes.size !== 1 || !runtimes.has(expectedRuntime)) {
    const found = [...runtimes].join(", ") || "an unknown version";
    problems.push(`The suite ran on ${found}, not ${expectedRuntime}`);
  }
  for (const [file, title] of REQUIRED_TESTS) {
    if (!passed.some((test) => test.file === file && test.title === title)) {
      problems.push(`The test "${title}" in ${file} did not pass`);
    }
  }

  // Only the title of a vector test starts with the path of a pinned file.
  const statuses = new Map<string, string[]>();
  for (const { file, title, status } of tests) {
    if (title.startsWith("test/vectors/")) {
      const test = `${file}: ${title}`;
      statuses.set(test, [...(statuses.get(test) ?? []), status]);
    }
  }
  const checked = loadPinnedInventory().applicable.filter(({ location }) => {
    const identity = formatLocation(location);
    const test = `${VECTOR_FILES[location.source]}: ${identity}`;
    const [status = "not run", ...repeated] = statuses.get(test) ?? [];
    statuses.delete(test);
    const outcome = repeated.length > 0 ? `run ${repeated.length + 1} times` : status;
    if (outcome !== "passed") {
      problems.push(`Vector ${outcome}: ${identity}`);
    }
    return outcome === "passed";
  });
  for (const test of statuses.keys()) {
    problems.push(`Unexpected vector test in ${test}`);
  }
  const vectors = countInventory({ applicable: checked, excluded: [] }).byBoundary;
  const named = (wanted: (status: string) => boolean) =>
    tests.filter(({ status }) => wanted(status)).map(({ file, title }) => `${file}: ${title}`);
  problems.push(...named((status) => status === "failed").map((test) => `Failed: ${test}`));
  const skipped = named((status) => status !== "passed" && status !== "failed");
  return { problems, tests: { passed: passed.length, skipped, vectors } };
}

/** Lists why the runtime or the skipped tests of a suite check are not the documented ones. */
export function suiteProblems(
  check: CheckName,
  node: string,
  skipped: readonly string[],
): string[] {
  const { suite } = REQUIRED_CHECKS[check];
  if (suite === undefined) {
    return [];
  }
  const { nodeMajor, orLater = false, skips } = suite;
  const problems = skipped
    .filter((test) => !skips.some((allowed) => allowed.test(test)))
    .map((test) => `The ${check} check skipped ${test}`);
  const major = Number.parseInt(node.slice(1), 10);
  if (!(orLater ? major >= nodeMajor : major === nodeMajor)) {
    const expected = `${nodeMajor}${orLater ? " or later" : ""}`;
    problems.push(`The ${check} check ran on Node.js ${node}, not ${expected}`);
  }
  return problems;
}

/** Reads the evidence of one check, or lists why it does not show a pass on tarball `sha256`. */
export function readEvidence(
  check: CheckName,
  entry: unknown,
  sha256: string,
): CheckEvidence | string[] {
  const node = get(entry, "node");
  if (get(entry, "check") !== check || typeof node !== "string") {
    return [`Missing evidence from the ${check} check`];
  }
  const { testsTarball, suite } = REQUIRED_CHECKS[check];
  if (!testsTarball) {
    return { check, node };
  }
  const problems: string[] = [];
  const tested = get(entry, "tarballSha256");
  if (tested !== sha256) {
    problems.push(
      `The ${check} check tested the tarball with SHA-256 ${String(tested)}, not ${sha256}`,
    );
  }
  if (suite === undefined) {
    return problems.length > 0 ? problems : { check, node, tarballSha256: sha256 };
  }

  const browsers: Browsers = { chromium: "", firefox: "", webkit: "" };
  for (const engine of ENGINES) {
    const version = get(entry, "browsers", engine);
    if (typeof version === "string" && version !== "") {
      browsers[engine] = version;
    } else {
      problems.push(`The ${check} check did not record a ${engine} version`);
    }
  }
  const vectors = EXPECTED_COUNTS.byBoundary;
  if (!isDeepStrictEqual(get(entry, "tests", "vectors"), vectors)) {
    problems.push(`The ${check} check did not pass the vectors of spec #21`);
  }
  const passed = get(entry, "tests", "passed");
  const skipped = get(entry, "tests", "skipped");
  if (typeof passed !== "number" || !Number.isSafeInteger(passed) || !Array.isArray(skipped)) {
    return [...problems, `The ${check} check did not record its passed and skipped tests`];
  }
  const tests = { passed, skipped: skipped.map(String), vectors };
  // Only the native checks are both required and allowed to skip.
  const native = tests.skipped.filter((test) => NATIVE_WEBCRYPTO.test(test)).length;
  const minimum = MINIMUM_TESTS - Math.min(native, 9);
  if (passed < minimum) {
    problems.push(`The ${check} check recorded ${passed} passed tests, fewer than ${minimum}`);
  }
  problems.push(...suiteProblems(check, node, tests.skipped));
  return problems.length > 0 ? problems : { check, node, tarballSha256: sha256, browsers, tests };
}

/** Reads the evidence each check left in `directory` and requires a pass on tarball `sha256`. */
export function collectEvidence(directory: string, sha256: string): CheckEvidence[] {
  const results = CHECK_NAMES.map((check) => {
    const path = join(directory, `${check}.json`);
    const entry = existsSync(path) ? parseJson(readFileSync(path, "utf8")) : undefined;
    return readEvidence(check, entry, sha256);
  });
  const problems = results.flatMap((result) => (Array.isArray(result) ? result : []));
  if (problems.length > 0) {
    throw new Stop(problems);
  }
  return results.flatMap((result) => (Array.isArray(result) ? [] : [result]));
}

/**
 * Reads a release record. Requires it to come from run `runId`, to say that the run staged its
 * tarball and to hold passing evidence of every check for that tarball.
 */
export function readStagedRecord(path: string, runId: string): unknown {
  const record = parseJson(readFileSync(path, "utf8"));
  const recordedRun = get(record, "run", "id");
  if (recordedRun !== runId) {
    throw new Stop([`The record belongs to run ${String(recordedRun)}, not ${runId}`]);
  }
  const outcome = get(record, "stage", "outcome");
  if (outcome !== "staged") {
    throw new Stop([
      `The run's submission outcome is ${String(outcome)}: ${String(get(record, "stage", "detail"))}`,
      "Do not approve or announce a stage from this run. Reject any stage it left by ID with npm " +
        "2FA, then dispatch a fresh run.",
    ]);
  }
  const sha256 = String(get(record, "tarball", "sha256"));
  const recorded = get(record, "checks");
  const entries: unknown[] = Array.isArray(recorded) ? recorded : [];
  const reasons = CHECK_NAMES.flatMap((check) => {
    const entry = entries.find((candidate) => get(candidate, "check") === check);
    const result = readEvidence(check, entry, sha256);
    return Array.isArray(result) ? result : [];
  });
  if (reasons.length > 0) {
    throw new Stop(reasons);
  }
  return record;
}
