import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

// Isolate fixture repositories from the contributor's Git configuration and
// from any hook environment this suite happens to run in.
const env: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};
delete env.GIT_DIR;
delete env.GIT_INDEX_FILE;
delete env.GIT_WORK_TREE;

interface Result {
  status: number | null;
  output: string;
}

function run(cwd: string, command: string, args: string[], input?: string): Result {
  const result = spawnSync(command, args, { cwd, env, input, encoding: "utf8" });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

function git(cwd: string, ...args: string[]): string {
  const result = run(cwd, "git", args);
  expect(result.status, result.output).toBe(0);
  return result.output;
}

function write(project: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), content);
  }
}

function read(project: string, path: string): string {
  return readFileSync(join(project, path), "utf8");
}

/**
 * Creates a committed Git repository with this repository's top-level
 * configuration, its installed tooling and the given files.
 */
function createProject(files: Record<string, string>): string {
  const project = mkdtempSync(join(tmpdir(), "ml-dsa-tooling-"));
  const tracked = run(repoRoot, "git", ["ls-files", "--cached", "--others", "--exclude-standard"]);
  for (const path of tracked.output.split("\n")) {
    if (path !== "" && !path.includes("/")) {
      copyFileSync(join(repoRoot, path), join(project, path));
    }
  }
  symlinkSync(join(repoRoot, "node_modules"), join(project, "node_modules"), "dir");
  write(project, files);
  git(project, "init", "--quiet", "--initial-branch=main");
  git(project, "add", "--all");
  git(project, "commit", "--quiet", "--no-verify", "--message=chore: create fixture");
  return project;
}

const cleanSource = `export function byteLength(bytes: Uint8Array): number {
  if (bytes.byteLength === 0) {
    return 0;
  }
  return bytes.byteLength;
}
`;

describe("read-only checks", () => {
  it("pass on a clean tree without rewriting it", () => {
    const project = createProject({ "src/index.ts": cleanSource });

    const result = run(project, "npm", ["run", "check"]);

    expect(result.status, result.output).toBe(0);
    expect(git(project, "status", "--porcelain")).toBe("");
  });

  it.each([
    {
      violation: "a conditional body without braces",
      script: "lint",
      source: "export function sign(x: number): number {\n  if (x > 0) return 1;\n  return 0;\n}\n",
    },
    {
      violation: "an explicit any",
      script: "lint",
      source: "export function parse(x: any): number {\n  return x;\n}\n",
    },
    {
      violation: "a type assertion without a justified exception",
      script: "lint",
      source: "export function view(x: unknown): Uint8Array {\n  return x as Uint8Array;\n}\n",
    },
    {
      violation: "a non-null assertion",
      script: "lint",
      source: "export function first(x: Uint8Array): number {\n  return x[0]!;\n}\n",
    },
    {
      violation: "an implicit any",
      script: "typecheck",
      source: "export function identity(x) {\n  return x;\n}\n",
    },
    {
      violation: "a library outside ES2022, ES2024.ArrayBuffer and WebWorker",
      script: "typecheck",
      source: 'export const keys = Object.groupBy([1], () => "key");\n',
    },
    {
      violation: "misformatting",
      script: "format:check",
      source: "export const value   =   1\n",
    },
  ])("fail on $violation without rewriting the tree", ({ script, source }) => {
    const project = createProject({ "src/index.ts": source });

    expect(run(project, "npm", ["run", script]).status).not.toBe(0);
    expect(run(project, "npm", ["run", "check"]).status).not.toBe(0);
    expect(git(project, "status", "--porcelain")).toBe("");
    expect(read(project, "src/index.ts")).toBe(source);
  });

  it("accept a type assertion carrying a justified exception", () => {
    const project = createProject({
      "src/index.ts": `export function view(memory: WebAssembly.Memory): ArrayBuffer {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- Fixed WASM memory is never shared.
  return memory.buffer as ArrayBuffer;
}
`,
    });

    const result = run(project, "npm", ["run", "check"]);

    expect(result.status, result.output).toBe(0);
  });

  it("skip vendored, generated and vector fixture paths", () => {
    const unformatted = '{"tcId":1,   "msg":"00"}';
    const project = createProject({
      "src/index.ts": cleanSource,
      "src/generated/wasm.ts": "export const wasm   =   'AGFzbQ' as string\n",
      "vendor/upstream/probe.ts": "export function f(x: any) { if (x) return x }\n",
      "test/vectors/acvp/vectors.json": unformatted,
    });

    const result = run(project, "npm", ["run", "check"]);

    expect(result.status, result.output).toBe(0);
    expect(read(project, "test/vectors/acvp/vectors.json")).toBe(unformatted);
  });
});
