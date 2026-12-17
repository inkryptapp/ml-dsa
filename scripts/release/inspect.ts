// Shows pending npm stages and the public registry state of a release version.
//
//   node scripts/release/inspect.ts <version>
//
// A maintainer runs this with their own npm session before every release dispatch and before any
// retry. It only reads: `npm stage list` and `npm view`. It exits 0 only when no stage of the
// version is pending and the version is not public, so a fresh run may submit it.
import { DIST_TAG, PACKAGE, PUBLIC_REGISTRY, Stop, get, main, npm, parseJson } from "./release.ts";

const text = (value: unknown, key: string): string => {
  const field = get(value, key);
  return typeof field === "string" ? field : "";
};

// Revalidate cached registry data, so stale metadata from before a publication cannot clear it.
const FRESH = ["--prefer-online", "--offline=false"];

await main(() => {
  const version = process.argv[2] ?? "";
  if (version === "") {
    throw new Stop(["Usage: node scripts/release/inspect.ts <version>"]);
  }

  const listed = npm([
    "stage",
    "list",
    PACKAGE,
    "--json",
    `--registry=${PUBLIC_REGISTRY}`,
    ...FRESH,
  ]);
  const stages = parseJson(listed.stdout);
  if (listed.status !== 0 || !Array.isArray(stages)) {
    throw new Stop([`Cannot list pending stages of ${PACKAGE}. Sign in with npm and retry.`]);
  }
  console.log(`Pending stages of ${PACKAGE}: ${stages.length}`);
  for (const stage of stages) {
    console.log(
      `  ${text(stage, "id")} ${text(stage, "packageName")}@${text(stage, "version")} ` +
        `tag ${text(stage, "tag")}, ${text(stage, "status")}, ` +
        `staged by ${text(stage, "actor")} at ${text(stage, "createdAt")}`,
    );
  }

  // Ask the public registry for the exact version, so neither a configured registry nor a
  // configured default tag can hide a published version.
  const viewed = npm([
    "view",
    `${PACKAGE}@${version}`,
    "version",
    "--json",
    `--registry=${PUBLIC_REGISTRY}`,
    `--tag=${DIST_TAG}`,
    ...FRESH,
  ]);
  const answer = parseJson(viewed.stdout);
  const reasons: string[] = [];
  if (viewed.status === 0 && answer === version) {
    reasons.push(
      `${PACKAGE}@${version} is already public. Never publish it again; verify the publication instead.`,
    );
  } else if (get(answer, "error", "code") === "E404") {
    console.log(`${PACKAGE}@${version} is not on the public registry`);
  } else {
    throw new Stop([`Cannot read the public registry state of ${PACKAGE}. Retry the inspection.`]);
  }
  for (const stage of stages) {
    if (text(stage, "packageName") === PACKAGE && text(stage, "version") === version) {
      reasons.push(
        `Stage ${text(stage, "id")} already holds ${PACKAGE}@${version} under ${text(stage, "tag")}. ` +
          `Reject stage ${text(stage, "id")} by ID with npm 2FA, then dispatch a fresh run.`,
      );
    }
  }
  if (reasons.length > 0) {
    throw new Stop(reasons);
  }
  console.log(
    `No pending stage and no public ${PACKAGE}@${version}. A fresh run may stage it under ${DIST_TAG}.`,
  );
});
