// In a release check, ML_DSA_TARBALL names the release tarball. This proves that the package the
// suite installed and tested holds exactly that tarball's files and bytes, however the global
// setup obtained it. The release evidence requires this test to have passed.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { expect, inject, it, onTestFinished } from "vitest";

import { INSTALLED_TARBALL_TEST } from "../../scripts/release/release.ts";

const tarball = process.env["ML_DSA_TARBALL"];

function files(directory: string): Map<string, Buffer> {
  const entries = readdirSync(directory, { recursive: true, withFileTypes: true });
  return new Map(
    entries
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const path = join(entry.parentPath, entry.name);
        return [relative(directory, path), readFileSync(path)];
      }),
  );
}

it.runIf(tarball !== undefined)(INSTALLED_TARBALL_TEST, () => {
  const extracted = mkdtempSync(join(tmpdir(), "ml-dsa-release-tarball-"));
  onTestFinished(() => rmSync(extracted, { recursive: true, force: true }));
  execFileSync("tar", ["-xzf", tarball ?? "", "-C", extracted]);

  const expected = files(join(extracted, "package"));
  const installed = files(join(inject("consumerDir"), "node_modules", "ml-dsa"));

  expect([...installed.keys()].sort()).toEqual([...expected.keys()].sort());
  for (const [path, bytes] of expected) {
    expect(installed.get(path)?.equals(bytes), path).toBe(true);
  }
});
