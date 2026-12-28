// Release identity, dispatch and tooling rules shared by the release workflows and the
// maintainer's scripts. checks.ts holds the rules for the evidence of the checks.
// docs/releasing.md describes the procedure they enforce.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { CheckEvidence } from "./checks.ts";

export const PACKAGE = "ml-dsa";
export const REPOSITORY = "inkryptapp/ml-dsa";
export const WORKFLOW = `${REPOSITORY}/.github/workflows/release.yml@refs/heads/main`;
export const DIST_TAG = "latest";
/** The scripts read stages and published versions here, whatever the npm configuration says. */
export const PUBLIC_REGISTRY = "https://registry.npmjs.org/";
export const NODE_MINIMUM = "22.14.0";
export const NPM_MINIMUM = "11.15.0";

export const BROWSER_MATRICES = ["full", "current-stable", "reuse"] as const;
export type BrowserMatrix = (typeof BROWSER_MATRICES)[number];

export type StageOutcome =
  | { outcome: "submitting" }
  | { outcome: "staged"; id: string; transparencyLog: string }
  | { outcome: "uncertain"; detail: string }
  | { outcome: "inconsistent"; id: string; detail: string };

export interface ReleaseRecord {
  repository: string;
  workflow: string;
  run: { id: string; attempt: string; url: string };
  commit: string;
  package: string;
  version: string;
  distTag: string;
  tarball: { file: string; sha256: string; integrity: string };
  tooling: { node: string; npm: string };
  checks: CheckEvidence[];
  buildAudit: string;
  browserEvidence: { matrix: BrowserMatrix; source: string };
  stage: StageOutcome;
}

/** Thrown with every reason a release step must stop. */
export class Stop extends Error {
  readonly reasons: string[];
  constructor(reasons: string[]) {
    super(reasons.join("\n"));
    this.reasons = reasons;
  }
}

export interface Digests {
  sha256: string;
  /** Subresource integrity string, as npm reports it. */
  integrity: string;
}

export function digests(bytes: Uint8Array): Digests {
  return {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
  };
}

type Env = Record<string, string | undefined>;

/** Reads a nested property of parsed JSON, or undefined where the path does not exist. */
export function get(value: unknown, ...keys: string[]): unknown {
  let current = value;
  for (const key of keys) {
    current =
      typeof current === "object" && current !== null
        ? Object.getOwnPropertyDescriptor(current, key)?.value
        : undefined;
  }
  return current;
}

/** Parses JSON output, or returns undefined when the output is not JSON. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A version under the `latest` tag: x.y.z without a prerelease or build suffix. */
export const RELEASE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** Reads a release record. Requires it to come from run `runId` and to say that the run staged. */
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
        "2FA, then dispatch a fresh run. If the version is already public, investigate instead and " +
        "never publish it again.",
    ]);
  }
  return record;
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Dispatch {
  repository: string;
  workflow: string;
  run: { id: string; attempt: string; url: string };
  commit: string;
  version: string;
  buildAudit: string;
  browserEvidence: { matrix: BrowserMatrix; source: string };
}

export const isHttpsUrl = (value: unknown): value is string => {
  try {
    return typeof value === "string" && new URL(value).protocol === "https:";
  } catch {
    return false;
  }
};

/**
 * Confirms the run is a maintainer dispatch of the release workflow on main at the reviewed
 * release commit, and that the maintainer supplied the release evidence.
 */
export function confirmDispatch(env: Env): Dispatch {
  const reasons: string[] = [];
  const expect = (ok: boolean, reason: string) => {
    if (!ok) {
      reasons.push(reason);
    }
  };
  expect(
    env["GITHUB_EVENT_NAME"] === "workflow_dispatch",
    `The run must be a maintainer dispatch, not ${env["GITHUB_EVENT_NAME"]}`,
  );
  expect(
    env["GITHUB_REF"] === "refs/heads/main",
    `The run must be dispatched on main, not ${env["GITHUB_REF"]}`,
  );
  expect(
    env["GITHUB_WORKFLOW_REF"] === WORKFLOW,
    `The run must use ${WORKFLOW}, not ${env["GITHUB_WORKFLOW_REF"]}`,
  );
  expect(
    /^[0-9a-f]{40}$/.test(env["RELEASE_SHA"] ?? ""),
    "The reviewed release commit must be a full 40-character commit SHA",
  );
  expect(
    env["GITHUB_SHA"] === env["RELEASE_SHA"],
    `The run SHA ${env["GITHUB_SHA"]} is not the reviewed release commit ${env["RELEASE_SHA"]}`,
  );
  expect(
    RELEASE_VERSION.test(env["RELEASE_VERSION"] ?? ""),
    `The version must be a release version x.y.z for the ${DIST_TAG} tag, not ${env["RELEASE_VERSION"]}`,
  );
  expect(
    env["GITHUB_RUN_ATTEMPT"] === "1",
    "A re-run cannot submit a release. Inspect pending stages and the registry, then dispatch a fresh run",
  );
  expect(
    env["REGISTRY_CHECKED"] === "true",
    "Inspect pending stages and the public registry before the dispatch and confirm it",
  );
  expect(isHttpsUrl(env["BUILD_AUDIT"]), "Missing build audit evidence: give an https URL");
  expect(isHttpsUrl(env["BROWSER_EVIDENCE"]), "Missing real-browser evidence: give an https URL");
  const matrix = BROWSER_MATRICES.find((value) => value === env["BROWSER_MATRIX"]);
  expect(
    matrix !== undefined,
    `The real-browser matrix must be one of ${BROWSER_MATRICES.join(", ")}`,
  );
  if (reasons.length > 0 || matrix === undefined) {
    throw new Stop(reasons);
  }

  const id = env["GITHUB_RUN_ID"] ?? "";
  return {
    repository: REPOSITORY,
    workflow: WORKFLOW,
    run: {
      id,
      attempt: env["GITHUB_RUN_ATTEMPT"] ?? "",
      url: `${env["GITHUB_SERVER_URL"]}/${REPOSITORY}/actions/runs/${id}`,
    },
    commit: env["RELEASE_SHA"] ?? "",
    version: env["RELEASE_VERSION"] ?? "",
    buildAudit: env["BUILD_AUDIT"] ?? "",
    browserEvidence: { matrix, source: env["BROWSER_EVIDENCE"] ?? "" },
  };
}

export interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export function run(
  command: "npm" | "gh" | "git",
  args: string[],
  options: { cwd?: string; env?: Env } = {},
): CommandResult {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    encoding: "utf8",
  });
  if (result.error) {
    throw result.error;
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

export const npm = (args: string[], options?: { cwd?: string; env?: Env }): CommandResult =>
  run("npm", args, options);

/**
 * Checks the Node.js runtime and the npm CLI on PATH against the release minimums and against the
 * `engines.node` range of that npm CLI. Compares versions with the semver module npm bundles.
 */
export function checkTooling(env: Env): { node: string; npm: string } {
  const version = npm(["--version"], { env }).stdout.trim();
  const installation = join(
    npm(["prefix", "--global"], { env }).stdout.trim(),
    "lib",
    "node_modules",
    "npm",
  );
  const manifest = parseJson(readFileSync(join(installation, "package.json"), "utf8"));
  const semver: {
    valid(version: string): string | null;
    gte(a: string, b: string): boolean;
    satisfies(version: string, range: string): boolean;
  } = createRequire(join(installation, "package.json"))("semver");

  const node = process.version;
  const engines = String(get(manifest, "engines", "node"));
  const reasons: string[] = [];
  if (!semver.gte(node, NODE_MINIMUM)) {
    reasons.push(`Node.js ${node} is older than ${NODE_MINIMUM}`);
  }
  if (semver.valid(version) === null || !semver.gte(version, NPM_MINIMUM)) {
    reasons.push(`npm ${version} is older than ${NPM_MINIMUM}`);
  }
  if (version !== get(manifest, "version")) {
    reasons.push(`npm on PATH reports ${version}, but ${installation} holds another version`);
  }
  if (!semver.satisfies(node, engines)) {
    reasons.push(`npm ${version} supports Node.js ${engines}, not ${node}`);
  }
  if (reasons.length > 0) {
    throw new Stop(reasons);
  }
  return { node, npm: version };
}

/** Runs a script's main function and turns a Stop into a readable failure. */
export async function main(script: () => void | Promise<void>): Promise<void> {
  try {
    await script();
  } catch (error) {
    if (error instanceof Stop) {
      const annotation = process.env["GITHUB_ACTIONS"] === "true" ? "::error::" : "";
      for (const reason of error.reasons) {
        console.error(`${annotation}${reason}`);
      }
      console.error("Stopped.");
      process.exitCode = 1;
      return;
    }
    throw error;
  }
}
