import { mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { inject } from "vitest";

import { type Site, buildSite } from "../../scripts/benchmark/bundle.ts";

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
