// Builds the package, packs it with `npm pack` and installs the tarball into a fresh consumer
// project once per test run. Package tests load only what that consumer installed.
import { execFileSync, execSync } from "node:child_process";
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
const run = (command: string, cwd: string, env: NodeJS.ProcessEnv = {}): string =>
  execSync(command, { cwd, env: { ...process.env, ...env }, encoding: "utf8" });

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
  // The shell finds npm.cmd on Windows but splits paths with spaces, so the command lines hold
  // none: the destination goes through the environment and the tarballs are relative.
  //
  // npm 10 still runs `prepare` with --ignore-scripts. GIT_CONFIG keeps it from changing the
  // clone's Git configuration. Running it in the background keeps its output out of the JSON on
  // stdout.
  const tarballs = tarballNames(
    run("npm pack --json --ignore-scripts --foreground-scripts=false", root, {
      GIT_CONFIG: join(work, "gitconfig"),
      npm_config_pack_destination: work,
    }),
  );

  const consumerDir = join(work, "consumer");
  mkdirSync(consumerDir);
  writeFileSync(
    join(consumerDir, "package.json"),
    JSON.stringify({ name: "consumer", private: true, type: "module" }),
  );
  const specs = tarballs.map((filename) => `../${filename}`).join(" ");
  run(`npm install --ignore-scripts --no-audit --no-fund --no-package-lock ${specs}`, consumerDir);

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
