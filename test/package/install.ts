// Installs the package tarball into a fresh consumer project once per test run. Package tests
// load only what that consumer installed.
//
// By default the setup builds the sources and packs them with `npm pack`. Set ML_DSA_TARBALL to
// the absolute path of an already built .tgz tarball to test that file instead, without building
// or packing anything.
import { execFileSync, execSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    /** Directory of the consumer project that installed the packed tarball. */
    consumerDir: string;
    /** Absolute path of the tarball that the consumer project installed. */
    tarball: string;
    /** URL that `import "ml-dsa"` resolves to in the consumer project. */
    entryUrl: string;
  }
}

const root = join(import.meta.dirname, "..", "..");
const run = (command: string, cwd: string, env: NodeJS.ProcessEnv = {}): string =>
  execSync(command, { cwd, env: { ...process.env, ...env }, encoding: "utf8" });

/** Reads the tarball file name from what `npm pack --json` prints for one package. */
function tarballName(output: string): string {
  const packs: unknown = JSON.parse(output);
  if (!Array.isArray(packs) || packs.length !== 1) {
    throw new Error("npm pack did not print a JSON array with one entry");
  }
  const [pack]: unknown[] = packs;
  if (
    typeof pack !== "object" ||
    pack === null ||
    !("filename" in pack) ||
    typeof pack.filename !== "string"
  ) {
    throw new Error("npm pack printed an entry without a file name");
  }
  return pack.filename;
}

/** Builds the sources and packs them into `work`. Returns the path of the tarball. */
function packSources(work: string): string {
  execFileSync(process.execPath, [join(root, "scripts", "package", "build.ts")], { cwd: root });
  // The shell finds npm.cmd on Windows but splits paths with spaces, so the command line holds
  // none: the destination goes through the environment.
  //
  // npm 10 still runs `prepare` with --ignore-scripts. GIT_CONFIG keeps it from changing the
  // clone's Git configuration. Running it in the background keeps its output out of the JSON on
  // stdout.
  const output = run("npm pack --json --ignore-scripts --foreground-scripts=false", root, {
    GIT_CONFIG: join(work, "gitconfig"),
    npm_config_pack_destination: work,
  });
  return join(work, tarballName(output));
}

/**
 * Returns the real path of the tarball that ML_DSA_TARBALL names, or `undefined` if the variable is
 * unset. Throws unless the value is the absolute path of an existing .tgz file, a suffix that npm
 * needs to read the file as a tarball rather than a directory. The real path has no symbolic links
 * or `..` segments for npm to resolve differently.
 */
export function prebuiltTarball(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const tarball = isAbsolute(value) && existsSync(value) ? realpathSync.native(value) : undefined;
  if (tarball === undefined || !tarball.endsWith(".tgz") || !statSync(tarball).isFile()) {
    throw new Error(
      `ML_DSA_TARBALL must be an absolute path to an existing .tgz file, not ${JSON.stringify(value)}`,
    );
  }
  return tarball;
}

/**
 * Installs the package into a new consumer project in `work` and returns the project's
 * directory and the installed tarball. The package is the `prebuilt` tarball, or else a tarball
 * built and packed from the sources.
 */
export function installConsumer(
  work: string,
  prebuilt: string | undefined,
): { consumerDir: string; tarball: string } {
  const tarball = prebuilt ?? packSources(work);

  const consumerDir = join(work, "consumer");
  mkdirSync(consumerDir);
  // The manifest names the tarball, so no path reaches the shell.
  writeFileSync(
    join(consumerDir, "package.json"),
    JSON.stringify({
      name: "consumer",
      private: true,
      type: "module",
      dependencies: { "ml-dsa": `file:${tarball}` },
    }),
  );
  run("npm install --ignore-scripts --no-audit --no-fund --no-package-lock", consumerDir);
  return { consumerDir, tarball };
}

export default function setup(project: TestProject) {
  const prebuilt = prebuiltTarball(process.env["ML_DSA_TARBALL"]);
  const work = mkdtempSync(join(tmpdir(), "ml-dsa-package-"));
  const { consumerDir, tarball } = installConsumer(work, prebuilt);

  // Node.js resolves the bare specifier from the consumer, as an application would.
  const entryUrl = execFileSync(
    process.execPath,
    ["--input-type=module", "--eval", 'process.stdout.write(import.meta.resolve("ml-dsa"))'],
    { cwd: consumerDir, encoding: "utf8" },
  );

  project.provide("consumerDir", consumerDir);
  project.provide("entryUrl", entryUrl);
  project.provide("tarball", tarball);
  return () => rmSync(work, { recursive: true, force: true });
}
