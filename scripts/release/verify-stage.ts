// Matches a pending npm stage to the release record of the run that submitted it.
//
//   node scripts/release/verify-stage.ts <release-record.json> <run-id> <stage-id>
//
// A maintainer runs this with their own npm session before approving a stage. It requires the
// record to come from the given run, to name the stage ID as staged and to hold every required
// result for the tested tarball. It reads the stage's dist-tag with `npm stage view`, downloads
// the stage with `npm stage download` and requires its bytes to match the record. It never
// approves. docs/releasing.md lists the checks that stay manual, such as the provenance entry.
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import {
  DIST_TAG,
  PUBLIC_REGISTRY,
  REQUIRED_CHECKS,
  Stop,
  UUID,
  digests,
  get,
  main,
  npm,
  parseJson,
  testedTarball,
} from "./release.ts";

await main(() => {
  const [recordPath = "", runId = "", stageId = ""] = process.argv.slice(2);
  if (recordPath === "" || runId === "" || !UUID.test(stageId)) {
    throw new Stop([
      "Usage: node scripts/release/verify-stage.ts <release-record.json> <run-id> <stage-id>",
    ]);
  }
  const record = parseJson(readFileSync(recordPath, "utf8"));

  const recordedRun = get(record, "run", "id");
  if (recordedRun !== runId) {
    throw new Stop([`The record belongs to run ${String(recordedRun)}, not ${runId}`]);
  }
  const outcome = get(record, "stage", "outcome");
  if (outcome !== "staged") {
    throw new Stop([
      `The run's submission outcome is ${String(outcome)}: ${String(get(record, "stage", "detail"))}`,
      "Do not approve a stage from this run. Reject any stage it left by ID with npm 2FA, " +
        "then dispatch a fresh run.",
    ]);
  }
  const recordedStage = get(record, "stage", "id");
  if (recordedStage !== stageId) {
    throw new Stop([`The run ${runId} staged ${String(recordedStage)}, not ${stageId}`]);
  }

  const reasons: string[] = [];
  const sha256 = String(get(record, "tarball", "sha256"));
  const checks = get(record, "checks");
  for (const [check, { testsTarball }] of Object.entries(REQUIRED_CHECKS)) {
    const passed =
      Array.isArray(checks) &&
      checks.some(
        (entry: unknown) =>
          get(entry, "check") === check && (!testsTarball || testedTarball(entry, sha256)),
      );
    if (!passed) {
      reasons.push(`The record has no passed ${check} check of the tested tarball`);
    }
  }
  if (reasons.length > 0) {
    throw new Stop(reasons);
  }

  const registry = `--registry=${PUBLIC_REGISTRY}`;
  // Shows npm's errors even when the npm configuration silences them.
  const loglevel = "--loglevel=error";
  const viewed = npm(["stage", "view", stageId, "--json", registry, loglevel]);
  if (viewed.status !== 0) {
    process.stderr.write(viewed.stderr);
    throw new Stop([
      `Cannot view stage ${stageId}. Resolve the npm error, such as a missing sign-in, and retry.`,
    ]);
  }
  const tag = get(parseJson(viewed.stdout), "tag");
  if (tag !== DIST_TAG) {
    reasons.push(`The stage has tag ${String(tag)}, not ${DIST_TAG}`);
  }

  const directory = mkdtempSync(join(tmpdir(), "ml-dsa-stage-"));
  // --no-json keeps the file name on stdout even when the npm configuration turns json on.
  const downloaded = npm(["stage", "download", stageId, "--no-json", registry, loglevel], {
    cwd: directory,
  });
  const file = downloaded.stdout.trim().split("\n").at(-1) ?? "";
  if (downloaded.status !== 0 || file === "") {
    process.stderr.write(downloaded.stderr);
    throw new Stop([...reasons, `Cannot download stage ${stageId}. Retry the verification.`]);
  }
  const bytes = readFileSync(join(directory, basename(file)));
  const digest = digests(bytes);
  if (digest.sha256 !== sha256 || digest.integrity !== get(record, "tarball", "integrity")) {
    reasons.push(`The downloaded stage has SHA-256 ${digest.sha256}, not the tested ${sha256}`);
  }
  if (reasons.length > 0) {
    throw new Stop([
      ...reasons,
      `Do not approve stage ${stageId}. Reject it by ID with npm 2FA:`,
      `  npm stage reject ${stageId} ${registry}`,
    ]);
  }

  const transparencyLog = String(get(record, "stage", "transparencyLog"));
  console.log(
    [
      `Stage ${stageId} matches run ${runId}:`,
      `  ${String(get(record, "package"))}@${String(get(record, "version"))} under ${DIST_TAG}`,
      `  commit ${String(get(record, "commit"))}`,
      `  workflow ${String(get(record, "workflow"))}`,
      `  SHA-256 ${sha256}`,
      `  SHA-512 ${createHash("sha512").update(bytes).digest("hex")}`,
      "",
      "This script checked the run, the stage ID, the required results and the bytes. Before you",
      'approve, complete steps 2 to 5 of "Verify the stage" in docs/releasing.md: the run page,',
      "private vulnerability reporting, the build audit and real-browser evidence, and the",
      `provenance entry ${transparencyLog}. Only then approve this stage, and only this one,`,
      "with npm 2FA:",
      "",
      `  npm stage approve ${stageId} ${registry}`,
    ].join("\n"),
  );
});
