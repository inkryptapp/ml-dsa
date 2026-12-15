// Builds the package, packs it with `npm pack` and installs the tarball into a fresh consumer
// project once per test run. Package tests load only what that consumer installed.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    /** Directory of the consumer project that installed the packed tarball. */
    consumerDir: string;
    /** URL that `import "ml-dsa"` resolves to in the consumer project. */
    entryUrl: string;
  }
}

const root = join(import.meta.dirname, "..", "..");
// `npm test` names its CLI script in npm_execpath. Node.js runs it without a shell, which would
// split paths with spaces on Windows.
const npmCli = process.env["npm_execpath"];
// npm 10 runs `prepare` even with --ignore-scripts; keep it from rewriting the shared Git hooks.
const env = { ...process.env, SKIP_INSTALL_SIMPLE_GIT_HOOKS: "1" };
const npm = (args: readonly string[], cwd: string): string =>
  npmCli === undefined
    ? execFileSync("npm", args, { cwd, env, encoding: "utf8" })
    : execFileSync(process.execPath, [npmCli, ...args], { cwd, env, encoding: "utf8" });

/** Reads the tarball file names from what `npm pack --json` prints. */
function tarballNames(output: string): string[] {
  const packs: unknown = JSON.parse(output);
  if (!Array.isArray(packs)) {
    throw new Error("npm pack did not print a JSON array");
  }
  return packs.map((pack: unknown) => {
    if (
      typeof pack !== "object" ||
      pack === null ||
      !("filename" in pack) ||
      typeof pack.filename !== "string"
    ) {
      throw new Error("npm pack printed an entry without a file name");
    }
    return pack.filename;
  });
}

export default function setup(project: TestProject) {
  const work = mkdtempSync(join(tmpdir(), "ml-dsa-package-"));
  execFileSync(process.execPath, [join(root, "scripts", "package", "build.ts")], { cwd: root });
  // npm 10 still runs `prepare` with --ignore-scripts, and `npm pack` runs scripts in the
  // foreground by default, so their output would land in the JSON on stdout.
  const tarballs = tarballNames(
    npm(
      [
        "pack",
        "--json",
        "--ignore-scripts",
        "--foreground-scripts=false",
        "--pack-destination",
        work,
      ],
      root,
    ),
  ).map((filename) => join(work, filename));

  const consumerDir = join(work, "consumer");
  mkdirSync(consumerDir);
  writeFileSync(
    join(consumerDir, "package.json"),
    JSON.stringify({ name: "consumer", private: true, type: "module" }),
  );
  npm(
    ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--no-package-lock", ...tarballs],
    consumerDir,
  );

  // Node.js resolves the bare specifier from the consumer, as an application would.
  const entryUrl = execFileSync(
    process.execPath,
    ["--input-type=module", "--eval", 'process.stdout.write(import.meta.resolve("ml-dsa"))'],
    { cwd: consumerDir, encoding: "utf8" },
  );

  project.provide("consumerDir", consumerDir);
  project.provide("entryUrl", entryUrl);
  return () => rmSync(work, { recursive: true, force: true });
}
