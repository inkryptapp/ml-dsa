// Generates the GitHub Release notes of a recorded release with git-cliff.
//
//   node scripts/release/notes.ts <release-record.json> <notes.md>
//
// Run from a checkout with the full history and tags. The notes cover the commits after the
// previous release tag through the recorded commit, or the whole history through that commit for
// the first release. cliff.toml sets their format.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { runGitCliff } from "git-cliff";

import { Stop, get, main, parseJson, run } from "./release.ts";

await main(async () => {
  const [recordPath = "", output = ""] = process.argv.slice(2);
  if (recordPath === "" || output === "") {
    throw new Stop(["Usage: node scripts/release/notes.ts <release-record.json> <notes.md>"]);
  }
  const record = parseJson(readFileSync(recordPath, "utf8"));
  const commit = String(get(record, "commit"));
  const tag = `v${String(get(record, "version"))}`;

  const merged = run("git", ["tag", "--merged", commit, "--sort=-version:refname"]);
  if (merged.status !== 0) {
    process.stderr.write(merged.stderr);
    throw new Stop([`Cannot read the release tags in the history of ${commit}`]);
  }
  // A retry finds the tag of this release, which an earlier attempt created.
  const previous = merged.stdout
    .split("\n")
    .find((name) => /^v\d+\.\d+\.\d+$/.test(name) && name !== tag);
  const range = previous === undefined ? commit : `${previous}..${commit}`;

  const config = join(import.meta.dirname, "..", "..", "cliff.toml");
  await runGitCliff(["--config", config, "--tag", tag, "--output", output, range]);
});
