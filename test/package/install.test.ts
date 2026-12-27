import { execSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, onTestFinished, test } from "vitest";

import { installConsumer, prebuiltTarball } from "./install.ts";

/** A new temporary directory that the test removes when it finishes. */
function temporary(): string {
  const directory = mkdtempSync(join(tmpdir(), "ml-dsa-install-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

describe("installing the package under test", { timeout: 60_000 }, () => {
  test("installs the tarball that ML_DSA_TARBALL names instead of building and packing", () => {
    // A tarball that building and packing the sources could never produce.
    const prebuilt = temporary();
    const sources = join(prebuilt, "sources");
    mkdirSync(sources);
    writeFileSync(
      join(sources, "package.json"),
      JSON.stringify({ name: "ml-dsa", version: "1.2.3-prebuilt", files: ["prebuilt.js"] }),
    );
    writeFileSync(join(sources, "prebuilt.js"), "");
    execSync("npm pack --ignore-scripts", {
      cwd: sources,
      env: { ...process.env, npm_config_pack_destination: prebuilt },
      stdio: "ignore",
    });
    const tarball = join(prebuilt, "ml-dsa-1.2.3-prebuilt.tgz");

    const work = temporary();
    const installation = installConsumer(work, prebuiltTarball(tarball));
    const installed = join(installation.consumerDir, "node_modules", "ml-dsa");

    // Building and packing would leave a tarball and a Git configuration in the work directory.
    expect(readdirSync(work)).toEqual(["consumer"]);
    expect(installation.tarball).toBe(realpathSync(tarball));

    expect(readdirSync(installed).sort()).toEqual(["package.json", "prebuilt.js"]);
    expect(JSON.parse(readFileSync(join(installed, "package.json"), "utf8"))).toMatchObject({
      version: "1.2.3-prebuilt",
    });
  });

  test.for([
    ["empty", ""],
    ["relative", "ml-dsa-0.0.0.tgz"],
    ["missing", join(tmpdir(), "ml-dsa-missing", "ml-dsa-0.0.0.tgz")],
    ["a directory", tmpdir()],
    ["an existing file without the .tgz suffix", fileURLToPath(import.meta.url)],
  ] as const)("rejects an ML_DSA_TARBALL path that is %s", ([, path]) => {
    expect(() => prebuiltTarball(path)).toThrow(/^ML_DSA_TARBALL must be an absolute/);
  });

  test("resolves symbolic links before `..` segments, as the file system does", () => {
    const directory = temporary();
    mkdirSync(join(directory, "real", "inner"), { recursive: true });
    writeFileSync(join(directory, "real", "ml-dsa.tgz"), "");
    symlinkSync(join(directory, "real", "inner"), join(directory, "link"), "dir");

    // Collapsing `..` first, as npm does, would name a file that does not exist.
    expect(prebuiltTarball([directory, "link", "..", "ml-dsa.tgz"].join(sep))).toBe(
      realpathSync(join(directory, "real", "ml-dsa.tgz")),
    );
  });

  test("builds and packs the sources when ML_DSA_TARBALL is unset", () => {
    expect(prebuiltTarball(undefined)).toBeUndefined();
  });
});
