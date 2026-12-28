import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vitest";

import {
  RUN_ID,
  STAGE_ID,
  approve,
  commands,
  createFixture,
  createRepository,
  readRecord,
} from "./harness.ts";

/** Another stage's ID, as a maintainer would have from the local 0.5.0-rc.1. The fake npm holds no such stage. */
const CANDIDATE_ID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

// The scripts' part of docs/first-release.md. The other tests in this directory cover each stop.
// The fixture's fakes are Unix shebang scripts. The workflows run on Ubuntu.
it.skipIf(process.platform === "win32")(
  "takes the stage of the run from the dispatch to the announcement, and refuses another stage's ID",
  { timeout: 30_000 },
  () => {
    const fixture = createFixture();
    const { answers } = fixture.scenario;
    const { checkout, commit, git, remoteTag } = createRepository(fixture);
    commit("feat: derive public keys");
    writeFileSync(
      join(checkout, "package.json"),
      JSON.stringify({ name: "ml-dsa", version: "0.5.0" }),
    );
    git("add", "package.json");
    const released = commit("chore(release): 0.5.0");
    fixture.env["RELEASE_SHA"] = released;
    fixture.env["GITHUB_SHA"] = released;
    const run = (script: string, ...args: string[]) => fixture.run(script, args, checkout);
    const pass = (script: string, ...args: string[]) => {
      const result = run(script, ...args);
      expect(result.status, result.stderr).toBe(0);
      return result.stdout;
    };

    // The release run.
    pass("confirm.ts");
    pass("stage.ts");
    expect(readRecord(fixture)).toMatchObject({
      commit: released,
      version: "0.5.0",
      distTag: "latest",
      stage: { outcome: "staged", id: STAGE_ID },
    });

    // The maintainer verifies the stage. The ID of the local candidate leads to no approval.
    const candidate = run("verify-stage.ts", fixture.record, RUN_ID, CANDIDATE_ID);
    expect(candidate.status).toBe(1);
    expect(candidate.stderr).toContain(`staged ${STAGE_ID}, not ${CANDIDATE_ID}`);
    expect(candidate.stdout).not.toContain("npm stage approve");
    answers["stage view"] = { stdout: JSON.stringify({ id: STAGE_ID, tag: "latest" }) };
    answers["stage download"] = { download: fixture.tarball };
    fixture.scenario.downloadVersion = "0.5.0";
    const verified = pass("verify-stage.ts", fixture.record, RUN_ID, STAGE_ID);
    expect(verified).toContain(`npm stage approve ${STAGE_ID} `);
    expect(verified).not.toContain(CANDIDATE_ID);

    // Announcing before the approval stops, so the workflow never reaches its `announce` job.
    const outputs = join(fixture.dir, "output");
    fixture.env["GITHUB_OUTPUT"] = outputs;
    answers["view"] = { status: 1, stderr: "npm error code E404\n" };
    const early = run("verify-publication.ts", fixture.record, RUN_ID);
    expect(early.status).toBe(1);
    expect(early.stderr).toContain("Pending: npm does not show ml-dsa@0.5.0");
    expect(existsSync(outputs)).toBe(false);

    approve(fixture);
    pass("verify-publication.ts", fixture.record, RUN_ID);
    expect(readFileSync(outputs, "utf8")).toBe(`version=0.5.0\ncommit=${released}\n`);
    expect(remoteTag("v0.5.0")).toBe("");
    expect(fixture.ghCalls().filter(([command]) => command === "release")).toEqual([]);

    const notes = join(fixture.dir, "notes.md");
    pass("notes.ts", "0.5.0", released, notes);
    answers["release view"] = { status: 1, stderr: "release not found\n" };
    answers["release create"] = { stdout: "https://github.com/inkryptapp/ml-dsa/releases/v0.5.0" };
    pass("announce.ts", "0.5.0", released, notes);
    expect(remoteTag("v0.5.0")).toBe(released);
    expect(fixture.ghCalls().filter((args) => args[1] === "create")).toHaveLength(1);

    // Every npm command of the scripts. None of them approves or rejects.
    expect(commands(fixture).filter((name) => !["--version", "prefix"].includes(name))).toEqual([
      "stage publish",
      "stage view",
      "stage download",
      "view",
      "view",
      "pack",
    ]);
  },
);
