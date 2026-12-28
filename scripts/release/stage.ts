// Submits the tested release tarball for npm approval with `npm stage publish`.
//
//   node scripts/release/stage.ts
//
// The staging job in .github/workflows/release.yml runs this with GitHub OIDC and no npm token.
// Before submission it confirms the dispatch, recomputes the tarball's SHA-256, checks the
// package identity, the evidence of every release check and the npm tooling. It writes the
// release record to RELEASE_RECORD before and after the submission. docs/releasing.md explains
// each stop.
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";

import { collectEvidence } from "./checks.ts";
import {
  type CommandResult,
  DIST_TAG,
  PACKAGE,
  PUBLIC_REGISTRY,
  type ReleaseRecord,
  type StageOutcome,
  Stop,
  UUID,
  checkTooling,
  confirmDispatch,
  digests,
  get,
  main,
  npm,
  parseJson,
} from "./release.ts";

/** Reads what `npm stage publish --json` reported and decides whether the tested bytes are staged. */
function classify(result: CommandResult, version: string, integrity: string): StageOutcome {
  if (result.status !== 0) {
    return {
      outcome: "uncertain",
      detail: `npm stage publish exited with status ${result.status}`,
    };
  }
  const entry = get(parseJson(result.stdout), PACKAGE);
  const id = get(entry, "stageId");
  if (typeof id !== "string" || !UUID.test(id)) {
    return { outcome: "uncertain", detail: "npm stage publish reported no stage ID" };
  }
  const mismatches = Object.entries({ name: PACKAGE, version, integrity })
    .filter(([key, expected]) => get(entry, key) !== expected)
    .map(([key]) => `${key} ${String(get(entry, key))}`);
  if (mismatches.length > 0) {
    return {
      outcome: "inconsistent",
      id,
      detail: `npm staged ${mismatches.join(", ")}, not the tested tarball`,
    };
  }
  const transparencyLog = /transparency log: (https:\/\/\S+)/.exec(result.stderr)?.[1];
  if (transparencyLog === undefined) {
    return {
      outcome: "inconsistent",
      id,
      detail: "npm reported no provenance transparency log entry",
    };
  }
  return { outcome: "staged", id, transparencyLog };
}

await main(() => {
  const env = process.env;
  const dispatch = confirmDispatch(env);

  const tokens = Object.keys(env).filter(
    (name) => /^(node_auth_token|npm_token|npm_config_.*_auth.*)$/i.test(name) && env[name] !== "",
  );
  if (tokens.length > 0) {
    throw new Stop([
      `Staging uses GitHub OIDC only. Remove the npm credentials in ${tokens.join(", ")}`,
    ]);
  }

  const tarball = env["RELEASE_TARBALL"] ?? "";
  const file = `${PACKAGE}-${dispatch.version}.tgz`;
  if (!isAbsolute(tarball) || basename(tarball) !== file) {
    throw new Stop([`RELEASE_TARBALL must be the absolute path of the tested ${file}`]);
  }
  const bytes = readFileSync(tarball);
  const digest = digests(bytes);
  if (digest.sha256 !== env["RELEASE_SHA256"]) {
    throw new Stop([
      `The tarball's SHA-256 is ${digest.sha256}, not the tested ${env["RELEASE_SHA256"]}`,
    ]);
  }
  const checks = collectEvidence(env["RELEASE_EVIDENCE"] ?? "", digest.sha256);
  const tooling = checkTooling(env);

  const recordPath = env["RELEASE_RECORD"] ?? "";
  const record: ReleaseRecord = {
    ...dispatch,
    package: PACKAGE,
    distTag: DIST_TAG,
    tarball: { file, sha256: digest.sha256, integrity: digest.integrity },
    tooling,
    checks,
    stage: { outcome: "submitting" },
  };
  const save = () => {
    mkdirSync(dirname(recordPath), { recursive: true });
    writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`);
  };
  save();

  // An empty user and global configuration leaves npm only the OIDC exchange to authenticate.
  // npm refuses to start when one file is both, so each gets its own.
  const configs = mkdtempSync(join(tmpdir(), "ml-dsa-stage-"));
  const userconfig = join(configs, "user-npmrc");
  const globalconfig = join(configs, "global-npmrc");
  writeFileSync(userconfig, "");
  writeFileSync(globalconfig, "");
  const result = npm(
    [
      "stage",
      "publish",
      tarball,
      "--access",
      "public",
      "--provenance",
      "--tag",
      DIST_TAG,
      "--json",
    ],
    {
      cwd: dirname(tarball),
      env: { ...env, npm_config_userconfig: userconfig, npm_config_globalconfig: globalconfig },
    },
  );
  process.stderr.write(result.stderr);
  process.stdout.write(result.stdout);

  record.stage = classify(result, dispatch.version, digest.integrity);
  save();
  if (env["GITHUB_STEP_SUMMARY"]) {
    const json = JSON.stringify(record, null, 2);
    appendFileSync(
      env["GITHUB_STEP_SUMMARY"],
      `## Release record\n\n\`\`\`json\n${json}\n\`\`\`\n`,
    );
  }
  switch (record.stage.outcome) {
    case "staged":
      console.log(
        `Staged ${PACKAGE}@${dispatch.version} with stage ID ${record.stage.id}. ` +
          "Verify it as docs/releasing.md describes before approving it with npm 2FA.",
      );
      return;
    case "inconsistent":
      throw new Stop([
        `Stage ${record.stage.id} does not match the tested release: ${record.stage.detail}`,
        `Do not approve it. Reject stage ${record.stage.id} with npm 2FA and resolve the cause:`,
        `  npm stage reject ${record.stage.id} --registry=${PUBLIC_REGISTRY}`,
      ]);
    default:
      throw new Stop([
        `The submission outcome is uncertain: ${"detail" in record.stage ? record.stage.detail : "no result"}`,
        "Do not re-run this job. Inspect pending stages and the public registry first, " +
          "as docs/releasing.md describes.",
      ]);
  }
});
