import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { inject } from "vitest";

import { type Site, buildSite } from "../../scripts/benchmark/bundle.ts";
import type { Run, Settings } from "../../scripts/benchmark/model.ts";
import { runBenchmark } from "../../scripts/benchmark/run.ts";

const root = join(import.meta.dirname, "..", "..");

/** The tarball that the test run packed and installed. */
export function packedTarball(): string {
  const packed = join(inject("consumerDir"), "..");
  const name = readdirSync(packed).find((file) => /^ml-dsa-.*\.tgz$/.test(file));
  if (name === undefined) {
    throw new Error("the test setup kept no ml-dsa tarball");
  }
  return join(packed, name);
}

/**
 * Bundles the packed tarball and the two other libraries into a new directory below the project,
 * from where the entries resolve the project's dependencies. The caller removes it.
 */
export async function testSite(): Promise<{ directory: string; site: Site }> {
  mkdirSync(join(root, ".tmp"), { recursive: true });
  const directory = mkdtempSync(join(root, ".tmp", "benchmark-test-"));
  return { directory, site: await buildSite(packedTarball(), directory) };
}

export const SETTINGS: Settings = {
  startupTrials: 2,
  firstParameterSet: "ML-DSA-87",
  warmupMs: 6,
  batches: 2,
  batchMs: 2,
};

/** Creates a new directory below the project for one test file's runs. The caller removes it. */
export function runDirectory(): string {
  mkdirSync(join(root, ".tmp"), { recursive: true });
  return mkdtempSync(join(root, ".tmp", "benchmark-run-"));
}

/** Runs the benchmark in `work` with the Node.js stand-in for a browser. */
export async function runInNode(
  work: string,
  name: string,
  tarball: string,
  settings: Settings,
): Promise<Run> {
  const stand = join(work, "registry.tgz");
  writeFileSync(stand, "12345");
  return runBenchmark({
    directory: join(work, name),
    tarballs: { "ml-dsa": tarball, noble: stand, "mldsa-wasm": stand },
    settings,
    browser: {
      name: "Node.js",
      version: process.versions.node,
      launchArguments: [],
      open: (url) => {
        const child = spawn(
          process.execPath,
          [join(import.meta.dirname, "browser.ts"), url, join(work, `${name}-browser`)],
          {
            stdio: "inherit",
          },
        );
        return async () => void child.kill();
      },
    },
    log: () => {},
  });
}
