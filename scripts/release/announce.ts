// Tags the recorded commit of a verified publication and creates its GitHub Release.
//
//   node scripts/release/announce.ts <release-record.json> <notes.md>
//
// The `announce` job in .github/workflows/announce.yml runs this on the record that its `verify`
// job matched to the public npm version. It never contacts npm. Run from a checkout that has the
// recorded commit and may push to `origin`. Safe to repeat: it reuses a tag that resolves to the
// recorded commit and leaves a published release alone. It never moves a tag.
import { readFileSync } from "node:fs";

import { REPOSITORY, Stop, get, main, parseJson, run } from "./release.ts";

/** Reads the commit that `tag` resolves to on the remote, or undefined if the tag is missing. */
function remoteCommit(tag: string): string | undefined {
  const ref = `refs/tags/${tag}`;
  // Git lists the commit behind an annotated tag under the peeled name.
  const peeled = `${ref}^{}`;
  const listed = run("git", ["ls-remote", "origin", ref, peeled]);
  if (listed.status !== 0) {
    process.stderr.write(listed.stderr);
    throw new Stop([`Cannot read the remote tag ${tag}. Re-run the failed job.`]);
  }
  const commits = new Map(
    listed.stdout.split("\n").map((line) => {
      const [sha = "", name = ""] = line.split("\t");
      return [name, sha];
    }),
  );
  return commits.get(peeled) ?? commits.get(ref);
}

await main(() => {
  const [recordPath = "", notes = ""] = process.argv.slice(2);
  if (recordPath === "" || notes === "") {
    throw new Stop(["Usage: node scripts/release/announce.ts <release-record.json> <notes.md>"]);
  }
  const record = parseJson(readFileSync(recordPath, "utf8"));
  const commit = String(get(record, "commit"));
  const tag = `v${String(get(record, "version"))}`;

  if (remoteCommit(tag) === undefined) {
    const pushed = run("git", ["push", "origin", `${commit}:refs/tags/${tag}`]);
    if (pushed.status !== 0) {
      process.stderr.write(pushed.stderr);
      throw new Stop([
        `Cannot create the tag ${tag} at ${commit}. Follow "Retry the announcement" in ` +
          "docs/releasing.md.",
      ]);
    }
  }
  // `gh release create --verify-tag` only checks that the tag exists, not where it points.
  const resolved = remoteCommit(tag);
  if (resolved !== commit) {
    throw new Stop([
      `The remote tag ${tag} resolves to ${resolved}, not the verified release commit ${commit}`,
      "Do not announce this version. Find out who created the tag before you change it.",
    ]);
  }

  const repository = ["--repo", REPOSITORY];
  const viewed = run("gh", ["release", "view", tag, ...repository, "--json", "isDraft,url"]);
  if (viewed.status === 0) {
    const release = parseJson(viewed.stdout);
    const url = String(get(release, "url"));
    if (get(release, "isDraft") !== false) {
      throw new Stop([
        `A draft release of ${tag} exists at ${url}. Delete it, then re-run the failed job.`,
      ]);
    }
    console.log(`${tag} at ${commit} is already released: ${url}`);
    return;
  }
  if (viewed.stderr.trim() !== "release not found") {
    process.stderr.write(viewed.stderr);
    throw new Stop([`Cannot read the GitHub Release ${tag}. Re-run the failed job.`]);
  }
  const created = run("gh", [
    "release",
    "create",
    tag,
    ...repository,
    "--verify-tag",
    "--title",
    tag,
    "--notes-file",
    notes,
  ]);
  if (created.status !== 0) {
    process.stderr.write(created.stderr);
    throw new Stop([
      `The tag ${tag} exists, but gh could not create its release. Re-run the failed job.`,
    ]);
  }
  console.log(`Released ${tag} at ${commit}: ${created.stdout.trim()}`);
});
