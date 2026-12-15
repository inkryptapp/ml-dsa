import { spawn } from "node:child_process";
import {
  copyFileSync,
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
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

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
delete env["GIT_DIR"];
delete env["GIT_INDEX_FILE"];
delete env["GIT_WORK_TREE"];

interface Result {
  status: number | null;
  output: string;
}

function run(cwd: string, command: string, args: string[], input?: string): Promise<Result> {
  return new Promise((resolve, reject) => {
    // Open stdin only for commands that read it. A pipe nobody reads fails with EPIPE once the
    // command exits first.
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    let output = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, output }));
    if (input !== undefined) {
      // The command may still exit before reading all of its input; its status is the result.
      child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code !== "EPIPE") {
          reject(error);
        }
      });
      child.stdin?.end(input);
    }
  });
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await run(cwd, "git", args);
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

// Each test spawns pnpm and Git several times, and the tests run concurrently,
// so a loaded CI runner can exceed Vitest's 5-second default.
const timeout = 30_000;

const projects: string[] = [];

afterAll(() => {
  for (const project of projects.splice(0)) {
    rmSync(project, { recursive: true, force: true });
  }
});

function linkTools(project: string): void {
  symlinkSync(join(repoRoot, "node_modules"), join(project, "node_modules"), "dir");
}

/**
 * Creates a committed Git repository with this repository's top-level
 * configuration, its hooks, its installed tooling and the given files.
 */
async function createProject(files: Record<string, string>): Promise<string> {
  const project = mkdtempSync(join(tmpdir(), "ml-dsa-tooling-"));
  projects.push(project);
  const tracked = await run(repoRoot, "git", [
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
  ]);
  for (const path of tracked.output.split("\n")) {
    if (path !== "" && (!path.includes("/") || path.startsWith(".githooks/"))) {
      mkdirSync(dirname(join(project, path)), { recursive: true });
      copyFileSync(join(repoRoot, path), join(project, path));
    }
  }
  linkTools(project);
  write(project, files);
  await git(project, "init", "--quiet", "--initial-branch=main");
  // .gitignore matches only a node_modules directory, not the link to it.
  write(project, { ".git/info/exclude": "node_modules\n" });
  await git(project, "add", "--all");
  await git(project, "commit", "--quiet", "--no-verify", "--message=chore: create fixture");
  return project;
}

const cleanSource = `export function byteLength(bytes: Uint8Array): number {
  if (bytes.byteLength === 0) {
    return 0;
  }
  return bytes.byteLength;
}
`;

describe.concurrent("read-only checks", { timeout }, () => {
  it("pass on a clean tree without rewriting it", async () => {
    const project = await createProject({ "src/index.ts": cleanSource });

    const result = await run(project, "pnpm", ["run", "check"]);

    expect(result.status, result.output).toBe(0);
    expect(await git(project, "status", "--porcelain")).toBe("");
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
      violation: "an unchecked indexed access",
      script: "typecheck",
      source: "export function first(x: Uint8Array): number {\n  return x[0];\n}\n",
    },
    {
      violation: "an unused parameter",
      script: "typecheck",
      source: "export function zero(x: number): number {\n  return 0;\n}\n",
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
  ])("fail on $violation without rewriting the tree", async ({ script, source }) => {
    const project = await createProject({ "src/index.ts": source });

    expect((await run(project, "pnpm", ["run", script])).status).not.toBe(0);
    expect((await run(project, "pnpm", ["run", "check"])).status).not.toBe(0);
    expect(await git(project, "status", "--porcelain")).toBe("");
    expect(read(project, "src/index.ts")).toBe(source);
  });

  it("fail on a type error in a first-party declaration file", async () => {
    const project = await createProject({
      "src/index.ts": cleanSource,
      "src/types.d.ts": "export declare const key: UndeclaredKey;\n",
    });

    expect((await run(project, "pnpm", ["run", "typecheck"])).status).not.toBe(0);
  });

  it("accept a type assertion carrying a justified exception", async () => {
    const project = await createProject({
      "src/index.ts": `export function view(memory: WebAssembly.Memory): ArrayBuffer {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- Fixed WASM memory is never shared.
  return memory.buffer as ArrayBuffer;
}
`,
    });

    const result = await run(project, "pnpm", ["run", "check"]);

    expect(result.status, result.output).toBe(0);
  });

  it("skip vendored, generated and vector fixture paths", async () => {
    const unformatted = '{"tcId":1,   "msg":"00"}';
    const project = await createProject({
      "src/index.ts": cleanSource,
      "src/generated/wasm.ts": "export const wasm   =   'AGFzbQ' as string\n",
      "vendor/upstream/probe.ts": "export function f(x: any) { if (x) return x }\n",
      "test/vectors/acvp/vectors.json": unformatted,
    });

    const result = await run(project, "pnpm", ["run", "check"]);

    expect(result.status, result.output).toBe(0);
    expect(read(project, "test/vectors/acvp/vectors.json")).toBe(unformatted);
  });
});

describe.concurrent("pre-commit hook", { timeout }, () => {
  async function createHookedProject(files: Record<string, string>): Promise<string> {
    const project = await createProject(files);
    const prepare = await run(project, "pnpm", ["run", "prepare"]);
    expect(prepare.status, prepare.output).toBe(0);
    return project;
  }

  it("commits safely fixed staged files and keeps unstaged edits", async () => {
    const project = await createHookedProject({ "src/index.ts": "export {};\n" });
    const staged = `export function byteLength(bytes: Uint8Array): number {
  if (bytes.byteLength === 0) return 0
  return bytes.byteLength;
}
`;
    write(project, { "src/index.ts": staged });
    await git(project, "add", "src/index.ts");
    write(project, { "src/index.ts": `${staged}\nexport const draft = 1;\n` });

    await git(project, "commit", "--quiet", "--message=fix: return early");

    const fixed = `export function byteLength(bytes: Uint8Array): number {
  if (bytes.byteLength === 0) {
    return 0;
  }
  return bytes.byteLength;
}
`;
    expect(await git(project, "show", "HEAD:src/index.ts")).toBe(fixed);
    expect(read(project, "src/index.ts")).toBe(`${fixed}\nexport const draft = 1;\n`);
  });

  it("leaves files without staged changes untouched", async () => {
    const project = await createHookedProject({
      "src/index.ts": cleanSource,
      "src/other.ts": cleanSource,
    });
    const unstaged = "export const draft   =   1\n";
    write(project, { "src/other.ts": unstaged });
    write(project, { "src/index.ts": `${cleanSource}export const ready = 1;\n` });
    await git(project, "add", "src/index.ts");

    await git(project, "commit", "--quiet", "--message=feat: add ready");

    expect(read(project, "src/other.ts")).toBe(unstaged);
    expect(await git(project, "status", "--porcelain")).toBe(" M src/other.ts\n");
  });

  it("rejects a commit with a violation that has no safe fix", async () => {
    const project = await createHookedProject({ "src/index.ts": cleanSource });
    const head = await git(project, "rev-parse", "HEAD");
    const source = "export function parse(x: any): number {\n  return x;\n}\n";
    write(project, { "src/index.ts": source });
    await git(project, "add", "src/index.ts");

    const commit = await run(project, "git", ["commit", "--quiet", "--message=feat: parse"]);

    expect(commit.status).not.toBe(0);
    expect(await git(project, "rev-parse", "HEAD")).toBe(head);
    expect(read(project, "src/index.ts")).toBe(source);
  });

  it("commits pinned vector fixtures byte for byte", async () => {
    const project = await createHookedProject({ "src/index.ts": cleanSource });
    const vectors = '{"tcId":1,   "msg":"00"}';
    write(project, { "test/vectors/acvp/vectors.json": vectors });
    await git(project, "add", "test/vectors/acvp/vectors.json");

    await git(project, "commit", "--quiet", "--message=test: pin vectors");

    expect(await git(project, "show", "HEAD:test/vectors/acvp/vectors.json")).toBe(vectors);
  });

  it("stops a commit in a linked worktree until its tools are installed", async () => {
    const project = await createHookedProject({ "src/index.ts": cleanSource });
    const worktree = join(project, "linked");
    await git(project, "worktree", "add", "--quiet", "-b", "linked", worktree);
    write(worktree, { "src/index.ts": `${cleanSource}export const ready = 1;\n` });
    await git(worktree, "add", "src/index.ts");
    const head = await git(worktree, "rev-parse", "HEAD");

    const blocked = await run(worktree, "git", ["commit", "--quiet", "--message=feat: add ready"]);

    expect(blocked.status, blocked.output).not.toBe(0);
    expect(await git(worktree, "rev-parse", "HEAD")).toBe(head);
    expect(existsSync(join(worktree, "node_modules"))).toBe(false);

    linkTools(worktree);
    await git(worktree, "commit", "--quiet", "--message=feat: add ready");

    expect(await git(worktree, "rev-parse", "HEAD")).not.toBe(head);
  });

  it("runs the hook version of the worktree that commits", async () => {
    const project = await createHookedProject({ "src/index.ts": cleanSource });
    const worktree = join(project, "linked");
    await git(project, "worktree", "add", "--quiet", "-b", "linked", worktree);
    linkTools(worktree);
    write(worktree, { ".githooks/pre-commit": "#!/bin/sh\nexit 1\n" });

    const linked = await run(worktree, "git", ["commit", "--allow-empty", "--message=test: link"]);
    const main = await run(project, "git", ["commit", "--allow-empty", "--message=test: main"]);

    expect(linked.status, linked.output).not.toBe(0);
    expect(main.status, main.output).toBe(0);
  });
});

describe.concurrent("pull request title check", { timeout }, () => {
  function checkTitle(title: string): Promise<Result> {
    return run(repoRoot, "pnpm", ["run", "--silent", "check:pr-title"], title);
  }

  it.each([
    "feat: add ML-DSA-87 verification",
    "fix(wasm): reject unresolved symbols",
    "build!: require Node.js 22",
  ])("accepts %j", async (title) => {
    const result = await checkTitle(title);

    expect(result.status, result.output).toBe(0);
  });

  it.each(["Add ML-DSA-87 verification", "feat: Add ML-DSA-87 verification."])(
    "rejects %j",
    async (title) => {
      expect((await checkTitle(title)).status).not.toBe(0);
    },
  );
});
