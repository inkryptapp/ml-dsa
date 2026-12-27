import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { type Fixture, STAGE_ID, TLOG, commands, createFixture, makeTarball } from "./harness.ts";

const RUN_ID = "987654321";

/** A run that staged the tested tarball, and the stage npm reports for its ID. */
function stagedRun(): Fixture {
  const fixture = createFixture();
  expect(fixture.run("stage.ts").status).toBe(0);
  fixture.scenario.downloadVersion = "0.5.0";
  fixture.scenario.answers["stage view"] = {
    stdout: JSON.stringify({
      id: STAGE_ID,
      packageName: "ml-dsa",
      version: "0.5.0",
      tag: "latest",
      status: "pending",
      shasum: createHash("sha1").update(readFileSync(fixture.tarball)).digest("hex"),
      actor: "GitHub Actions",
    }),
  };
  fixture.scenario.answers["stage download"] = { download: fixture.tarball };
  return fixture;
}

function verify(fixture: Fixture, run = RUN_ID, stage = STAGE_ID) {
  return fixture.run("verify-stage.ts", [fixture.record, run, stage]);
}

function editRecord(fixture: Fixture, edit: (record: Record<string, unknown>) => void): void {
  const record: Record<string, unknown> = JSON.parse(readFileSync(fixture.record, "utf8"));
  edit(record);
  writeFileSync(fixture.record, JSON.stringify(record));
}

// The fake npm is a Unix shebang script found through PATH; the release workflow runs on Ubuntu.
describe.skipIf(process.platform === "win32")("verifying a stage before npm approval", () => {
  it("matches the downloaded stage to the release record and points to the provenance entry", () => {
    const fixture = stagedRun();

    const result = verify(fixture);

    expect(result.status, result.stderr).toBe(0);
    expect(commands(fixture).slice(-2)).toEqual(["stage view", "stage download"]);
    expect(result.stdout).toContain(fixture.sha256);
    expect(result.stdout).toContain(
      createHash("sha512").update(readFileSync(fixture.tarball)).digest("hex"),
    );
    expect(result.stdout).toContain(TLOG);
    // The approval command comes only after the manual checks the script cannot do.
    const approve = result.stdout.indexOf(`npm stage approve ${STAGE_ID} --registry=`);
    for (const manual of [
      'steps 2 to 5 of "Verify the stage" in docs/releasing.md',
      "run page",
      "private vulnerability reporting",
      "build audit and real-browser evidence",
      "provenance entry",
    ]) {
      expect(result.stdout.indexOf(manual), manual).toBeGreaterThan(-1);
      expect(result.stdout.indexOf(manual), manual).toBeLessThan(approve);
    }
  });

  it("finds the downloaded file when the maintainer's npm configuration turns json on", () => {
    const fixture = stagedRun();
    fixture.env["npm_config_json"] = "true";

    const result = verify(fixture);

    expect(result.status, result.stderr).toBe(0);
  });

  it("reads the stage from the public registry when the maintainer's npm uses a mirror", () => {
    const fixture = stagedRun();
    fixture.env["npm_config_registry"] = "https://mirror.example/";

    const result = verify(fixture);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(
      `npm stage approve ${STAGE_ID} --registry=https://registry.npmjs.org/`,
    );
  });

  it("stops when the downloaded bytes are not the tested tarball", () => {
    const fixture = stagedRun();
    const other = makeTarball(
      join(fixture.dir, "other", "ml-dsa-0.5.0.tgz"),
      { name: "ml-dsa", version: "0.5.0" },
      "export const substituted = true;\n",
    );
    fixture.scenario.answers["stage download"] = { download: other };

    const result = verify(fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/downloaded stage has SHA-256 [0-9a-f]{64}, not the tested/);
    expect(result.stdout).not.toContain("npm stage approve");
    expect(result.stderr).toContain(
      `npm stage reject ${STAGE_ID} --registry=https://registry.npmjs.org/`,
    );
  });

  it("stops when the stage carries another dist-tag", () => {
    const fixture = stagedRun();
    const view = JSON.parse(fixture.scenario.answers["stage view"]?.stdout ?? "{}");
    fixture.scenario.answers["stage view"] = { stdout: JSON.stringify({ ...view, tag: "next" }) };

    const result = verify(fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/stage has tag next, not latest/);
  });

  it.for(["stage view", "stage download"])(
    "shows npm's own error when %s fails, even if npm is set to silent",
    (command) => {
      const fixture = stagedRun();
      fixture.env["npm_config_loglevel"] = "silent";
      const error = "npm error code ECONNRESET\n";
      fixture.scenario.answers[command] = { status: 1, stderr: error };

      const result = verify(fixture);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(error);
      expect(result.stderr).toMatch(/Cannot (view|download) stage/);
      expect(result.stdout).not.toContain("npm stage approve");
    },
  );

  it("stops on a stage ID the run did not submit, such as the local candidate", () => {
    const fixture = stagedRun();

    const result = verify(fixture, RUN_ID, "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d");

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/run 987654321 staged .*, not 0a1b2c3d-/);
    expect(commands(fixture)).not.toContain("stage view");
  });

  it("stops on a record from another run", () => {
    const fixture = stagedRun();

    const result = verify(fixture, "111");

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/record belongs to run 987654321, not 111/);
  });

  it("stops when the run's outcome was not a staged submission", () => {
    const fixture = stagedRun();
    editRecord(fixture, (record) => {
      record["stage"] = { outcome: "uncertain", detail: "npm stage publish exited with status 1" };
    });

    const result = verify(fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /outcome is uncertain.*Reject any stage it left by ID with npm 2FA, then dispatch a fresh run/s,
    );
  });

  it("stops when the record lacks a browser engine of a test check", () => {
    const fixture = stagedRun();
    editRecord(fixture, (record) => {
      const checks: unknown = record["checks"];
      record["checks"] = Array.isArray(checks)
        ? checks.map((check: unknown) =>
            JSON.parse(JSON.stringify(check).replace(/"firefox":"[^"]*",?/, "")),
          )
        : checks;
    });

    const result = verify(fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/test-node-22 check did not record a firefox version/);
  });

  it.each([
    [
      "the tested vectors",
      "test-node-lts",
      /,"vectors":\{.*?\}\}/,
      "The test-node-lts check did not pass the vectors of spec #21",
    ],
    [
      "the tarball of the WebAssembly check",
      "wasm",
      /,"tarballSha256":"[0-9a-f]+"/,
      "The wasm check tested the tarball with SHA-256 undefined",
    ],
  ])("stops when the record lacks %s", (_, check, field, reason) => {
    const fixture = stagedRun();
    editRecord(fixture, (record) => {
      record["checks"] = JSON.parse(
        JSON.stringify(record["checks"]).replace(
          new RegExp(`("check":"${check}".*?)${field.source}`),
          "$1",
        ),
      );
    });

    const result = verify(fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(reason);
  });

  it("stops when the record lacks a required result", () => {
    const fixture = stagedRun();
    editRecord(fixture, (record) => {
      record["checks"] = [];
    });

    const result = verify(fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Missing evidence from the test-node-22 check/);
  });
});
