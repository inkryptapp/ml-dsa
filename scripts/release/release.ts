// Release identity, evidence and tooling rules shared by the release workflow and the
// maintainer's scripts. docs/releasing.md describes the procedure they enforce.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const PACKAGE = "ml-dsa";
export const REPOSITORY = "inkryptapp/ml-dsa";
export const WORKFLOW = `${REPOSITORY}/.github/workflows/release.yml@refs/heads/main`;
export const DIST_TAG = "latest";
/** The maintainer's scripts read stages and versions here, whatever the npm configuration says. */
export const PUBLIC_REGISTRY = "https://registry.npmjs.org/";
export const NODE_MINIMUM = "22.14.0";
export const NPM_MINIMUM = "11.15.0";

/** Release checks whose evidence must exist before submission, and whether each one tests the tarball. */
export const REQUIRED_CHECKS: Readonly<Record<string, { testsTarball: boolean }>> = {
  quality: { testsTarball: false },
  wasm: { testsTarball: false },
  "test-node-22": { testsTarball: true },
  "test-node-lts": { testsTarball: true },
};

/** Title of the test that proves the suite installed exactly the release tarball. */
export const INSTALLED_TARBALL_TEST =
  "the installed package holds exactly the files and bytes of the release tarball";

export const BROWSER_MATRICES = ["full", "current-stable", "reuse"] as const;
export type BrowserMatrix = (typeof BROWSER_MATRICES)[number];

/** What a release check job reports about itself after it passed. */
export interface CheckEvidence {
  check: string;
  node: string;
  tarballSha256?: string;
  browsers?: Browsers;
}

export const ENGINES = ["chromium", "firefox", "webkit"] as const;

/** Versions of the Playwright browser engines a check ran. */
export interface Browsers {
  chromium: string;
  firefox: string;
  webkit: string;
}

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
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(env["RELEASE_VERSION"] ?? ""),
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

/** Tells whether check evidence shows a test of the tarball `sha256` in every browser engine. */
export function testedTarball(entry: unknown, sha256: string): boolean {
  return (
    get(entry, "tarballSha256") === sha256 &&
    ENGINES.every((engine) => {
      const version = get(entry, "browsers", engine);
      return typeof version === "string" && version !== "";
    })
  );
}

/** Reads the evidence each release check left and requires every check to have tested `sha256`. */
export function collectEvidence(directory: string, sha256: string): CheckEvidence[] {
  const reasons: string[] = [];
  const evidence: CheckEvidence[] = [];
  for (const [check, { testsTarball }] of Object.entries(REQUIRED_CHECKS)) {
    const path = join(directory, `${check}.json`);
    const entry = existsSync(path) ? parseJson(readFileSync(path, "utf8")) : undefined;
    const node = get(entry, "node");
    if (get(entry, "check") !== check || typeof node !== "string") {
      reasons.push(`Missing evidence from the ${check} check`);
    } else if (!testsTarball) {
      evidence.push({ check, node });
    } else if (!testedTarball(entry, sha256)) {
      reasons.push(
        `The ${check} check did not test the tarball with SHA-256 ${sha256} in ${ENGINES.join(", ")}`,
      );
    } else {
      const browser = (engine: string) => String(get(entry, "browsers", engine));
      evidence.push({
        check,
        node,
        tarballSha256: sha256,
        browsers: {
          chromium: browser("chromium"),
          firefox: browser("firefox"),
          webkit: browser("webkit"),
        },
      });
    }
  }
  if (reasons.length > 0) {
    throw new Stop(reasons);
  }
  return evidence;
}

export interface NpmResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export function npm(args: string[], options: { cwd?: string; env?: Env } = {}): NpmResult {
  const result = spawnSync("npm", args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    encoding: "utf8",
  });
  if (result.error) {
    throw result.error;
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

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
export async function main(run: () => void | Promise<void>): Promise<void> {
  try {
    await run();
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
