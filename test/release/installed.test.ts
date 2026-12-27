// In CI and in a release, ML_DSA_TARBALL names the tarball that every check of the package uses.
// This proves that the package the suite installed and tested holds exactly that tarball's files and
// bytes, however the global setup obtained it. The evidence of the test checks requires it to pass.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { expect, inject, it, onTestFinished } from "vitest";

import { INSTALLED_TARBALL_TEST } from "../../scripts/release/checks.ts";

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
