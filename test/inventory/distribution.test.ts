import { execSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { afterAll, expect, test } from "vitest";

const root = join(import.meta.dirname, "..", "..");
const mirror = mkdtempSync(join(tmpdir(), "pack-mirror-"));

afterAll(() => rmSync(mirror, { recursive: true, force: true }));

/**
 * The package has no version yet, so `npm pack` cannot run in the repository itself. Pack a
 * mirror instead: the real package.json and ignore files, plus an empty stand-in for every
 * file under test/.
 */
test("npm pack leaves out the vector fixtures and inventory code", () => {
  const manifest: Record<string, unknown> = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  );
  // npm 10 runs `prepare` during `npm pack` even with --ignore-scripts, and its output would
  // corrupt the JSON on stdout. Scripts don't affect which files are packed.
  delete manifest["scripts"];
  writeFileSync(join(mirror, "package.json"), JSON.stringify({ version: "0.0.0", ...manifest }));
  for (const name of [".npmignore", ".gitignore"]) {
    if (existsSync(join(root, name))) {
      copyFileSync(join(root, name), join(mirror, name));
    }
  }
  const testFiles = readdirSync(join(root, "test"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)));
  for (const path of testFiles) {
    mkdirSync(dirname(join(mirror, path)), { recursive: true });
    const isIgnoreFile = [".npmignore", ".gitignore"].includes(basename(path));
    writeFileSync(join(mirror, path), isIgnoreFile ? readFileSync(join(root, path)) : "");
  }

  // A fixed command line through the shell also finds npm.cmd on Windows.
  const output = execSync("npm pack --dry-run --json --ignore-scripts", {
    cwd: mirror,
    encoding: "utf8",
  });
  const packs: { files: { path: string }[] }[] = JSON.parse(output);
  const packed = packs.flatMap((pack) => pack.files.map((file) => file.path));

  expect(testFiles).toContain(join("test", "vectors", "acvp", "provenance.json"));
  expect(packed).toContain("package.json");
  expect(packed.filter((path) => path.startsWith("test/"))).toEqual([]);
});
