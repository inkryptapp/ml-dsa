// Runs the release scripts as the workflow and the maintainer do, against a fake `npm` that
// records every call and answers from a scenario file. Nothing here reaches a registry.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { onTestFinished } from "vitest";

const root = join(import.meta.dirname, "..", "..");

// The fake npm installation borrows the semver module bundled with the real npm, as the staging
// job reads it from the npm installation it runs.
let realSemver: string | undefined;
function semverOfRealNpm(): string {
  // npm names its own entry point in npm_execpath. `npm root --global` follows a custom prefix.
  realSemver ??= join(
    execFileSync("npm", ["exec", "--call", "node -p process.env.npm_execpath"], {
      encoding: "utf8",
    }).trim(),
    "..",
    "..",
    "node_modules",
    "semver",
  );
  return realSemver;
}

export const RELEASE_SHA = "0123456789abcdef0123456789abcdef01234567";
export const STAGE_ID = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
export const BROWSERS = { chromium: "149.0.7795.2", firefox: "151.0", webkit: "26.4" };
/** What a test check that ran the full suite records about its tests. Counts are from spec #21. */
export const TESTS = {
  passed: 3000,
  skipped: [],
  vectors: {
    public: { "ML-DSA-44": 215, "ML-DSA-65": 245, "ML-DSA-87": 276 },
    keygen: { "ML-DSA-44": 25, "ML-DSA-65": 25, "ML-DSA-87": 25 },
    "private-deterministic-seed": { "ML-DSA-44": 88, "ML-DSA-65": 98, "ML-DSA-87": 89 },
    "private-expanded-key": { "ML-DSA-44": 60, "ML-DSA-65": 60, "ML-DSA-87": 60 },
    "private-formatted-message": { "ML-DSA-44": 105, "ML-DSA-65": 105, "ML-DSA-87": 105 },
    "private-mu": { "ML-DSA-44": 113, "ML-DSA-65": 122, "ML-DSA-87": 122 },
  },
};
export const TLOG = "https://search.sigstore.dev/?logIndex=123456789";

/** What the fake `npm` answers for one command, keyed by its first words such as `stage publish`. */
export interface Answer {
  status?: number;
  stdout?: string;
  stderr?: string;
  /** For `stage download`: the file to copy into the working directory. */
  download?: string;
}

export interface Scenario {
  version: string;
  engines: string;
  /** Integrity `stage publish` reports. Defaults to the SHA-512 of the file it was given. */
  stagedIntegrity?: string;
  /** Version in the file name `stage download` writes. */
  downloadVersion?: string;
  answers: Record<string, Answer>;
}

export interface Call {
  args: string[];
  cwd: string;
  userconfig: string | undefined;
  globalconfig: string | undefined;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Packs `package/package.json` and `package/index.js` the way npm lays out a tarball. */
export function makeTarball(path: string, manifest: object, body = "export {};\n"): string {
  const source = mkdtempSync(join(tmpdir(), "ml-dsa-release-src-"));
  mkdirSync(join(source, "package"));
  writeFileSync(join(source, "package", "package.json"), JSON.stringify(manifest));
  writeFileSync(join(source, "package", "index.js"), body);
  mkdirSync(dirname(path), { recursive: true });
  // COPYFILE_DISABLE keeps macOS tar from adding AppleDouble entries.
  execFileSync("tar", ["-czf", path, "-C", source, "package"], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  rmSync(source, { recursive: true, force: true });
  return path;
}

const FAKE_NPM = `#!/usr/bin/env node
const { createHash } = require("node:crypto");
const { appendFileSync, copyFileSync, readFileSync } = require("node:fs");
const { basename, join } = require("node:path");
const scenario = JSON.parse(readFileSync(process.env.FAKE_NPM_SCENARIO, "utf8"));
const args = process.argv.slice(2);
const { npm_config_userconfig: userconfig, npm_config_globalconfig: globalconfig } = process.env;
appendFileSync(process.env.FAKE_NPM_LOG, JSON.stringify({
  args, cwd: process.cwd(), userconfig, globalconfig,
}) + "\\n");
// Like npm 11, refuse to start when one file is both the user and the global configuration.
if (userconfig !== undefined && userconfig === globalconfig) {
  process.stderr.write('double-loading config "' + userconfig + '" as "global"\\n');
  process.exit(1);
}
if (args[0] === "--version") {
  process.stdout.write(scenario.version + "\\n");
  process.exit(0);
}
if (args[0] === "prefix") {
  process.stdout.write(process.env.FAKE_NPM_PREFIX + "\\n");
  process.exit(0);
}
const key = args[0] === "stage" ? "stage " + args[1] : args[0];
const registry = args.find((arg) => arg.startsWith("--registry="))?.slice(11) ??
  process.env.npm_config_registry ?? "https://registry.npmjs.org/";
// A mirror registry holds no stages of the public package.
if (key.startsWith("stage ") && registry !== "https://registry.npmjs.org/") {
  process.stderr.write("npm error code E404\\n");
  process.exit(1);
}
const answer = scenario.answers[key];
if (!answer) {
  process.stderr.write("fake npm: no answer for " + key + "\\n");
  process.exit(1);
}
let stdout = answer.stdout ?? "";
if (key === "stage publish" && stdout.includes("@INTEGRITY@")) {
  const bytes = readFileSync(args[2]);
  const integrity = scenario.stagedIntegrity ??
    "sha512-" + createHash("sha512").update(bytes).digest("base64");
  stdout = stdout.replace("@INTEGRITY@", integrity);
}
if (answer.download) {
  const name = "ml-dsa-" + scenario.downloadVersion + "-" + args[2] + ".tgz";
  copyFileSync(answer.download, join(process.cwd(), name));
  // Like npm, print the file name only when json output is off.
  const json = args.includes("--json") || (process.env.npm_config_json === "true" && !args.includes("--no-json"));
  stdout = json ? "" : name + "\\n";
}
process.stdout.write(stdout);
// Like npm, log nothing when the configuration is silent, unless the command sets a level.
const silent = process.env.npm_config_loglevel === "silent" &&
  !args.some((arg) => arg.startsWith("--loglevel="));
process.stderr.write(silent ? "" : answer.stderr ?? "");
process.exit(answer.status ?? 0);
`;

export interface Fixture {
  dir: string;
  tarball: string;
  sha256: string;
  evidenceDir: string;
  record: string;
  env: Record<string, string>;
  scenario: Scenario;
  /** Writes the scenario the fake `npm` reads on its next call. */
  saveScenario(): void;
  calls(): Call[];
  run(script: string, args?: string[]): { status: number | null; stdout: string; stderr: string };
}

export function stagedOutput(version = "0.5.0", stageId = STAGE_ID): string {
  return JSON.stringify({
    "ml-dsa": {
      id: `ml-dsa@${version}`,
      name: "ml-dsa",
      version,
      integrity: "@INTEGRITY@",
      filename: `ml-dsa-${version}.tgz`,
      stageId,
    },
  });
}

/**
 * A release run at the point the staging job starts, with every required check passed. Call it
 * inside a test: the fixture's directory, including the scripts' temporary files, is removed when
 * the test finishes.
 */
export function createFixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "ml-dsa-release-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "tmp"));
  const tarball = makeTarball(join(dir, "release", "ml-dsa-0.5.0.tgz"), {
    name: "ml-dsa",
    version: "0.5.0",
  });
  const digest = sha256(readFileSync(tarball));

  const evidenceDir = join(dir, "evidence");
  mkdirSync(evidenceDir);
  const suite = { tarballSha256: digest, browsers: BROWSERS, tests: TESTS };
  const checks = [
    { check: "quality", node: "v26.4.0" },
    { check: "wasm", node: "v26.4.0", tarballSha256: digest },
    { check: "test-node-22", node: "v22.22.1", ...suite },
    { check: "test-node-lts", node: "v26.4.0", ...suite },
  ];
  for (const evidence of checks) {
    writeFileSync(join(evidenceDir, `${evidence.check}.json`), JSON.stringify(evidence));
  }

  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "npm"), FAKE_NPM);
  chmodSync(join(bin, "npm"), 0o755);
  const prefix = join(dir, "npm-prefix");
  const scenarioPath = join(dir, "scenario.json");
  const log = join(dir, "npm-calls.jsonl");
  writeFileSync(log, "");

  const scenario: Scenario = {
    version: "11.21.3",
    engines: "^20.17.0 || >=22.9.0",
    answers: {
      "stage publish": {
        stdout: stagedOutput(),
        stderr: `npm notice stage Provenance statement published to transparency log: ${TLOG}\n`,
      },
    },
  };

  const env: Record<string, string> = {
    PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
    HOME: dir,
    TMPDIR: join(dir, "tmp"),
    FAKE_NPM_SCENARIO: scenarioPath,
    FAKE_NPM_LOG: log,
    FAKE_NPM_PREFIX: prefix,
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: RELEASE_SHA,
    GITHUB_REPOSITORY: "inkryptapp/ml-dsa",
    GITHUB_WORKFLOW_REF: "inkryptapp/ml-dsa/.github/workflows/release.yml@refs/heads/main",
    GITHUB_RUN_ID: "987654321",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_SERVER_URL: "https://github.com",
    RELEASE_SHA,
    RELEASE_VERSION: "0.5.0",
    BUILD_AUDIT: "https://github.com/inkryptapp/ml-dsa/blob/main/docs/wasm-build.md",
    BROWSER_EVIDENCE: "https://github.com/inkryptapp/ml-dsa/issues/41#issuecomment-1",
    BROWSER_MATRIX: "full",
    REGISTRY_CHECKED: "true",
    RELEASE_TARBALL: tarball,
    RELEASE_SHA256: digest,
    RELEASE_EVIDENCE: evidenceDir,
    RELEASE_RECORD: join(dir, "record", "release-record.json"),
  };

  const fixture: Fixture = {
    dir,
    tarball,
    sha256: digest,
    evidenceDir,
    record: join(dir, "record", "release-record.json"),
    env,
    scenario,
    saveScenario() {
      const installation = join(prefix, "lib", "node_modules", "npm");
      if (!existsSync(installation)) {
        mkdirSync(join(installation, "node_modules"), { recursive: true });
        symlinkSync(semverOfRealNpm(), join(installation, "node_modules", "semver"));
      }
      writeFileSync(
        join(installation, "package.json"),
        JSON.stringify({
          name: "npm",
          version: fixture.scenario.version,
          engines: { node: fixture.scenario.engines },
        }),
      );
      writeFileSync(scenarioPath, JSON.stringify(fixture.scenario));
    },
    calls() {
      return readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line): Call => JSON.parse(line));
    },
    run(script, args = []) {
      fixture.saveScenario();
      const result = spawnSync(
        process.execPath,
        [join(root, "scripts", "release", script), ...args],
        {
          cwd: dir,
          env: fixture.env,
          encoding: "utf8",
        },
      );
      return { status: result.status, stdout: result.stdout, stderr: result.stderr };
    },
  };
  return fixture;
}

/** Changes the evidence one check left. A field set to `undefined` is removed. */
export function editEvidence(fixture: Fixture, check: string, change: object): void {
  const path = join(fixture.evidenceDir, `${check}.json`);
  const evidence: object = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...evidence, ...change }));
}

/** Reads the record the staging script left, if any. */
export function readRecord(fixture: Fixture): unknown {
  return existsSync(fixture.record) ? JSON.parse(readFileSync(fixture.record, "utf8")) : undefined;
}

/** Names the calls the fake `npm` received, such as `stage publish`. */
export function commands(fixture: Fixture): string[] {
  return fixture
    .calls()
    .map((call) => call.args.slice(0, call.args[0] === "stage" ? 2 : 1).join(" "));
}
