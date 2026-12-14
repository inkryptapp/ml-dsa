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
// The shell finds npm.cmd on Windows.
const npm = (args: readonly string[], cwd: string): string =>
  execFileSync("npm", args, { cwd, encoding: "utf8", shell: process.platform === "win32" });

export default function setup(project: TestProject) {
  const work = mkdtempSync(join(tmpdir(), "ml-dsa-package-"));
  npm(["run", "--silent", "build"], root);
  // Scripts stay off: `prepare` installs Git hooks and would print into the JSON on stdout.
  const packs: { filename: string }[] = JSON.parse(
    npm(["pack", "--json", "--ignore-scripts", "--pack-destination", work], root),
  );
  const tarballs = packs.map((pack) => join(work, pack.filename));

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
