// Runs the release scripts as the workflows and the maintainer do, against a fake `npm`, `gh` and
// `fetch` that answer from a scenario file. The fakes record every command. Git is real, with a
// local bare repository as the remote. Nothing here reaches a registry or GitHub.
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
import { pathToFileURL } from "node:url";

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

/** What the fake `npm` or `gh` answers for one command, keyed by its first words. */
export interface Answer {
  status?: number;
  stdout?: string;
  stderr?: string;
  /** For `stage download` and `pack`: the file to copy into the working directory. */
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
  /** Response to each URL that a script fetches. A URL that is not listed fails like a network. */
  responses: Record<string, { status: number; body: string }>;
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
const scenario = JSON.parse(readFileSync(process.env.FAKE_SCENARIO, "utf8"));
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
if (answer.download && key === "pack") {
  const name = basename(answer.download);
  copyFileSync(answer.download, join(process.cwd(), name));
  stdout = JSON.stringify([{ filename: name }]);
} else if (answer.download) {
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

const FAKE_GH = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const { answers } = JSON.parse(readFileSync(process.env.FAKE_SCENARIO, "utf8"));
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(args) + "\\n");
const key = args.slice(0, 2).join(" ");
const answer = answers[key] ?? { status: 1, stderr: "fake gh: no answer for " + key + "\\n" };
process.stdout.write(answer.stdout ?? "");
process.stderr.write(answer.stderr ?? "");
process.exit(answer.status ?? 0);
`;

/** Replaces `fetch` in every Node.js process of the fixture, which loads this with `--import`. */
const FAKE_FETCH = `import { readFileSync } from "node:fs";
globalThis.fetch = async (url) => {
  const { responses } = JSON.parse(readFileSync(process.env.FAKE_SCENARIO, "utf8"));
  const response = responses[url];
  if (response === undefined) {
    throw new TypeError("fetch failed");
  }
  return new Response(response.body, { status: response.status });
};
`;

export interface Fixture {
  dir: string;
  tarball: string;
  sha256: string;
  evidenceDir: string;
  record: string;
  env: Record<string, string>;
  scenario: Scenario;
  /** Writes the scenario that the fakes read on their next call. */
  saveScenario(): void;
  calls(): Call[];
  /** The arguments of every `gh` command. */
  ghCalls(): string[][];
  /** Runs a script in `cwd`, by default the fixture's directory. */
  run(
    script: string,
    args?: string[],
    cwd?: string,
  ): { status: number | null; stdout: string; stderr: string };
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
  writeFileSync(join(bin, "gh"), FAKE_GH);
  chmodSync(join(bin, "gh"), 0o755);
  const fakeFetch = join(dir, "fake-fetch.mjs");
  writeFileSync(fakeFetch, FAKE_FETCH);
  const prefix = join(dir, "npm-prefix");
  const scenarioPath = join(dir, "scenario.json");
  const log = join(dir, "npm-calls.jsonl");
  writeFileSync(log, "");
  const ghLog = join(dir, "gh-calls.jsonl");
  writeFileSync(ghLog, "");

  const scenario: Scenario = {
    version: "11.21.3",
    engines: "^20.17.0 || >=22.9.0",
    answers: {
      "stage publish": {
        stdout: stagedOutput(),
        stderr: `npm notice stage Provenance statement published to transparency log: ${TLOG}\n`,
      },
    },
    responses: {},
  };

  const env: Record<string, string> = {
    PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
    HOME: dir,
    TMPDIR: join(dir, "tmp"),
    FAKE_SCENARIO: scenarioPath,
    FAKE_NPM_LOG: log,
    FAKE_NPM_PREFIX: prefix,
    FAKE_GH_LOG: ghLog,
    NODE_OPTIONS: `--import=${pathToFileURL(fakeFetch).href}`,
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
    ghCalls() {
      return readFileSync(ghLog, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line): string[] => JSON.parse(line));
    },
    run(script, args = [], cwd = dir) {
      fixture.saveScenario();
      const result = spawnSync(
        process.execPath,
        [join(root, "scripts", "release", script), ...args],
        {
          cwd,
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

export const RUN_ID = "987654321";
/** Where npm serves the attestations of the released version. */
export const ATTESTATIONS_URL = "https://registry.npmjs.org/-/npm/v1/attestations/ml-dsa@0.5.0";
/** Stands for the signed bundle, which only the real `gh` can verify. */
export const PROVENANCE_BUNDLE = { mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json" };

/** What npm shows for the published version, from one `npm view` of the package. */
export function publicView(fixture: Fixture, latest = "0.5.0") {
  return {
    version: "0.5.0",
    dist: { integrity: `sha512-${sha512(fixture, "base64")}` },
    "dist-tags": { latest },
  };
}

export function sha512(fixture: Fixture, encoding: "hex" | "base64"): string {
  return createHash("sha512").update(readFileSync(fixture.tarball)).digest(encoding);
}

/** The signed claims that `gh attestation verify` reports for the provenance of the release. */
export function provenance(fixture: Fixture) {
  return {
    certificate: {
      sourceRepositoryURI: "https://github.com/inkryptapp/ml-dsa",
      sourceRepositoryDigest: fixture.env["RELEASE_SHA"],
      buildSignerURI:
        "https://github.com/inkryptapp/ml-dsa/.github/workflows/release.yml@refs/heads/main",
      runInvocationURI: `https://github.com/inkryptapp/ml-dsa/actions/runs/${RUN_ID}/attempts/1`,
    },
    subject: { name: "pkg:npm/ml-dsa@0.5.0", digest: { sha512: sha512(fixture, "hex") } },
  };
}

/** Formats provenance claims as `gh attestation verify --format json` prints them. */
export function verifiedOutput({ certificate, subject }: ReturnType<typeof provenance>): string {
  return JSON.stringify([
    {
      verificationResult: {
        signature: { certificate },
        statement: { predicateType: "https://slsa.dev/provenance/v1", subject: [subject] },
      },
    },
  ]);
}

/** Stages the release from `commit`, then publishes it as npm does after the approval. */
export function publish(fixture: Fixture, commit = RELEASE_SHA): void {
  fixture.env["RELEASE_SHA"] = commit;
  fixture.env["GITHUB_SHA"] = commit;
  const staged = fixture.run("stage.ts");
  if (staged.status !== 0) {
    throw new Error(staged.stderr);
  }
  approve(fixture);
}

/** Lets npm serve the staged release as it does after a maintainer approved the stage. */
export function approve(fixture: Fixture): void {
  const { answers, responses } = fixture.scenario;
  answers["view"] = { stdout: JSON.stringify(publicView(fixture)) };
  answers["pack"] = { download: fixture.tarball };
  answers["attestation verify"] = { stdout: verifiedOutput(provenance(fixture)) };
  responses[ATTESTATIONS_URL] = {
    status: 200,
    body: JSON.stringify({
      attestations: [
        {
          predicateType: "https://github.com/npm/attestation/tree/main/specs/publish/v0.1",
          bundle: { mediaType: "npm's own publish attestation" },
        },
        { predicateType: "https://slsa.dev/provenance/v1", bundle: PROVENANCE_BUNDLE },
      ],
    }),
  };
}

/** A checkout as the announcing jobs have it, with the full history and a bare `origin`. */
export interface Repository {
  checkout: string;
  remote: string;
  git(...args: string[]): string;
  /** Commits `message` on `main`, pushes it and returns the commit's SHA. */
  commit(message: string): string;
  /** The commit that the remote tag resolves to, or an empty string. */
  remoteTag(tag: string): string;
}

export function createRepository(fixture: Fixture): Repository {
  const checkout = join(fixture.dir, "checkout");
  const remote = join(fixture.dir, "remote.git");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
      cwd: checkout,
      env: fixture.env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  mkdirSync(checkout);
  git("init", "--quiet", "--initial-branch=main");
  git("init", "--quiet", "--bare", remote);
  git("remote", "add", "origin", remote);
  return {
    checkout,
    remote,
    git,
    commit(message) {
      // Like GitHub's squash merge, store the message as given, with its trailing whitespace.
      git("commit", "--quiet", "--allow-empty", "--cleanup=verbatim", "--message", message);
      git("push", "--quiet", "origin", "main");
      return git("rev-parse", "HEAD");
    },
    remoteTag(tag) {
      return git("--git-dir", remote, "for-each-ref", `refs/tags/${tag}`, "--format=%(objectname)");
    },
  };
}
