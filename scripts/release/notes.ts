// Generates the GitHub Release notes of a verified release with git-cliff.
//
//   node scripts/release/notes.ts <version> <commit> <notes.md>
//
// Run from a checkout with the full history and tags. The notes cover the commits after the
// previous release tag through the release commit, or the whole history through that commit for
// the first release. cliff.toml sets their format.
import { join } from "node:path";

import { runGitCliff } from "git-cliff";

import { Stop, main, run } from "./release.ts";

await main(async () => {
  const [version = "", commit = "", output = ""] = process.argv.slice(2);
  if (version === "" || commit === "" || output === "") {
    throw new Stop(["Usage: node scripts/release/notes.ts <version> <commit> <notes.md>"]);
  }
  const tag = `v${version}`;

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
