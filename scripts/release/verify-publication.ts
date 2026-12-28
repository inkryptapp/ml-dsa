// Matches the public npm version to the release record of the run that staged it.
//
//   node scripts/release/verify-publication.ts <release-record.json> <run-id>
//
// The `verify` job in .github/workflows/announce.yml runs this after a maintainer approved the
// stage. It requires the exact version and `latest` to name the recorded tarball, the public bytes
// to match it and npm's provenance attestation to name this repository, the release workflow, the
// recorded commit and the given run. Then it writes the version and the commit to GITHUB_OUTPUT.
// Each stop says whether the evidence is still pending, differs from the record or cannot be
// verified. docs/releasing.md describes what to do in each case.
//
// It does not judge the recorded check results again: the staging job and the maintainer did so
// before the approval, and later rules on main must not reject a release that is already public.
import { createHash } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import {
  DIST_TAG,
  PACKAGE,
  PUBLIC_REGISTRY,
  RELEASE_VERSION,
  REPOSITORY,
  Stop,
  WORKFLOW,
  digests,
  get,
  main,
  npm,
  parseJson,
  readStagedRecord,
  run,
} from "./release.ts";

const GITHUB = "https://github.com";
const PROVENANCE = "https://slsa.dev/provenance/v1";

/** Stops because npm has not shown the evidence yet, which says nothing about the release. */
function pending(reason: string): Stop {
  return new Stop([
    `Pending: ${reason}`,
    "Nothing was tagged. Wait for npm to process the approved stage, then verify again.",
  ]);
}

/** Lists each `[name, actual, expected]` whose values differ. */
function differences(values: readonly (readonly [string, unknown, string])[]): string[] {
  return values
    .filter(([, actual, expected]) => actual !== expected)
    .map(([name, actual, expected]) => `Mismatch: ${name} is ${String(actual)}, not ${expected}`);
}

function requireMatch(mismatches: string[]): void {
  if (mismatches.length > 0) {
    throw new Stop([
      ...mismatches,
      "Do not tag or announce this version, and do not publish it again. Investigate first.",
    ]);
  }
}

/** Downloads the provenance bundle that npm serves for `id`. */
async function fetchProvenance(id: string): Promise<unknown> {
  const url = `${PUBLIC_REGISTRY}-/npm/v1/attestations/${id}`;
  let body: unknown;
  try {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`status ${response.status}`);
    }
    body = parseJson(await response.text());
  } catch (error) {
    throw pending(`cannot read the attestations at ${url}: ${String(error)}`);
  }
  const attestations = get(body, "attestations");
  const entries: unknown[] = Array.isArray(attestations) ? attestations : [];
  const provenance = entries.find((entry) => get(entry, "predicateType") === PROVENANCE);
  const bundle = get(provenance, "bundle");
  if (bundle === undefined) {
    throw pending(`npm serves no provenance attestation at ${url}`);
  }
  return bundle;
}

await main(async () => {
  const [recordPath = "", runId = ""] = process.argv.slice(2);
  if (recordPath === "" || runId === "") {
    throw new Stop([
      "Usage: node scripts/release/verify-publication.ts <release-record.json> <run-id>",
    ]);
  }
  const record = readStagedRecord(recordPath, runId);
  const version = String(get(record, "version"));
  // npm would read other text after `ml-dsa@` as another source and could run code from there.
  if (!RELEASE_VERSION.test(version)) {
    throw new Stop([`The recorded version ${version} is not a release version x.y.z`]);
  }
  const commit = String(get(record, "commit"));
  const sha256 = String(get(record, "tarball", "sha256"));
  const integrity = String(get(record, "tarball", "integrity"));
  const id = `${PACKAGE}@${version}`;

  const options = ["--json", `--registry=${PUBLIC_REGISTRY}`, "--loglevel=error"];
  // One request answers for the version and the dist-tags, so a cache cannot put them out of step.
  const viewed = npm(["view", id, "version", "dist", "dist-tags", ...options]);
  if (viewed.status !== 0) {
    process.stderr.write(viewed.stderr);
    throw pending(`npm does not show ${id}`);
  }
  const view = parseJson(viewed.stdout);
  requireMatch(
    differences([
      ["the public version", get(view, "version"), version],
      [`the ${DIST_TAG} dist-tag`, get(view, "dist-tags", DIST_TAG), version],
      ["the integrity npm reports", get(view, "dist", "integrity"), integrity],
    ]),
  );

  const directory = mkdtempSync(join(tmpdir(), "ml-dsa-publication-"));
  const packed = npm(["pack", id, ...options], { cwd: directory });
  const output = parseJson(packed.stdout);
  const file = get(output, "0", "filename");
  if (packed.status !== 0 || typeof file !== "string") {
    process.stderr.write(packed.stderr);
    if (get(output, "error", "code") === "EINTEGRITY") {
      requireMatch([`Mismatch: npm serves other bytes for ${id} than its integrity describes`]);
    }
    throw pending(`npm cannot download ${id}`);
  }
  const tarball = join(directory, basename(file));
  const bytes = readFileSync(tarball);
  const digest = digests(bytes);
  requireMatch(
    differences([
      ["the SHA-256 of the public tarball", digest.sha256, sha256],
      ["the integrity of the public tarball", digest.integrity, integrity],
    ]),
  );

  const bundle = join(directory, "provenance.json");
  writeFileSync(bundle, JSON.stringify(await fetchProvenance(id)));
  const verified = run("gh", [
    "attestation",
    "verify",
    tarball,
    "--bundle",
    bundle,
    "--digest-alg",
    "sha512",
    "--repo",
    REPOSITORY,
    "--deny-self-hosted-runners",
    "--format",
    "json",
  ]);
  if (verified.status !== 0) {
    process.stderr.write(verified.stderr);
    throw new Stop([
      `Unverifiable: gh could not verify the provenance of ${id} for ${REPOSITORY}`,
      "Do not tag or announce this version. If gh failed for a temporary reason, such as the network, " +
        "verify again. Otherwise investigate.",
    ]);
  }
  const result = get(parseJson(verified.stdout), "0", "verificationResult");
  const certificate = get(result, "signature", "certificate");
  const subject = get(result, "statement", "subject", "0");
  const attempt = String(get(record, "run", "attempt"));
  const runUrl = `${GITHUB}/${REPOSITORY}/actions/runs/${runId}/attempts/${attempt}`;
  const sha512 = createHash("sha512").update(bytes).digest("hex");
  requireMatch(
    differences([
      ["the attested package", get(subject, "name"), `pkg:npm/${id}`],
      ["the attested SHA-512", get(subject, "digest", "sha512"), sha512],
      [
        "the attested repository",
        get(certificate, "sourceRepositoryURI"),
        `${GITHUB}/${REPOSITORY}`,
      ],
      ["the attested workflow", get(certificate, "buildSignerURI"), `${GITHUB}/${WORKFLOW}`],
      ["the attested commit", get(certificate, "sourceRepositoryDigest"), commit],
      ["the attested run", get(certificate, "runInvocationURI"), runUrl],
    ]),
  );

  const outputs = process.env["GITHUB_OUTPUT"];
  if (outputs) {
    appendFileSync(outputs, `version=${version}\ncommit=${commit}\n`);
  }
  console.log(
    [
      `${id} is public under ${DIST_TAG} and matches run ${runId}:`,
      `  commit ${commit}`,
      `  workflow ${WORKFLOW}`,
      `  SHA-256 ${sha256}`,
      "  provenance verified for this tarball, repository, workflow, commit and run",
    ].join("\n"),
  );
});
