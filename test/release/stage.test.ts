import { readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  BROWSERS,
  type Fixture,
  RELEASE_SHA,
  STAGE_ID,
  TESTS,
  TLOG,
  commands,
  createFixture,
  editEvidence,
  makeTarball,
  readRecord,
  stagedOutput,
} from "./harness.ts";

/** Runs the staging script and requires it to stop with `reason` before contacting npm's registry. */
function expectStopBeforeSubmission(fixture: Fixture, reason: RegExp): void {
  const result = fixture.run("stage.ts");
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(reason);
  expect(commands(fixture)).not.toContain("stage publish");
  expect(readRecord(fixture)).toBeUndefined();
}

// The fake npm is a Unix shebang script found through PATH; the release workflow runs on Ubuntu.
describe.skipIf(process.platform === "win32")("staging the tested tarball", () => {
  it("stages the explicit tested file once and records the release", () => {
    const fixture = createFixture();
    fixture.env["GITHUB_STEP_SUMMARY"] = join(fixture.dir, "summary.md");

    const result = fixture.run("stage.ts");

    expect(result.status, result.stderr).toBe(0);
    const publishes = fixture.calls().filter((call) => call.args[0] === "stage");
    expect(publishes).toHaveLength(1);
    expect(publishes[0]?.args).toEqual([
      "stage",
      "publish",
      fixture.tarball,
      "--access",
      "public",
      "--provenance",
      "--tag",
      "latest",
      "--json",
    ]);
    expect(readRecord(fixture)).toMatchObject({
      repository: "inkryptapp/ml-dsa",
      workflow: "inkryptapp/ml-dsa/.github/workflows/release.yml@refs/heads/main",
      run: {
        id: "987654321",
        attempt: "1",
        url: "https://github.com/inkryptapp/ml-dsa/actions/runs/987654321",
      },
      commit: RELEASE_SHA,
      package: "ml-dsa",
      version: "0.5.0",
      distTag: "latest",
      tarball: { file: "ml-dsa-0.5.0.tgz", sha256: fixture.sha256 },
      tooling: { npm: "11.21.3" },
      buildAudit: "https://github.com/inkryptapp/ml-dsa/blob/main/docs/wasm-build.md",
      browserEvidence: {
        matrix: "full",
        source: "https://github.com/inkryptapp/ml-dsa/issues/41#issuecomment-1",
      },
      checks: [
        { check: "quality" },
        { check: "wasm", tarballSha256: fixture.sha256 },
        { check: "test-node-22", tarballSha256: fixture.sha256, tests: TESTS },
        { check: "test-node-lts", tarballSha256: fixture.sha256, tests: TESTS },
      ],
      stage: { outcome: "staged", id: STAGE_ID, transparencyLog: TLOG },
    });
    expect(readFileSync(join(fixture.dir, "summary.md"), "utf8")).toContain(STAGE_ID);
  });

  it("stops when the tarball's SHA-256 is not the one the checks tested", () => {
    const fixture = createFixture();
    fixture.env["RELEASE_SHA256"] = "0".repeat(64);

    expectStopBeforeSubmission(fixture, /SHA-256 is [0-9a-f]{64}, not the tested 0{64}/);
  });

  it("stops when the bytes were substituted after the checks", () => {
    const fixture = createFixture();
    makeTarball(fixture.tarball, { name: "ml-dsa", version: "0.5.0" }, "export const x = 1;\n");

    expectStopBeforeSubmission(fixture, /not the tested/);
  });

  it("stops when a release check left no evidence", () => {
    const fixture = createFixture();
    rmSync(join(fixture.evidenceDir, "test-node-lts.json"));

    expectStopBeforeSubmission(fixture, /Missing evidence from the test-node-lts check/);
  });

  it.each(["wasm", "test-node-22", "test-node-lts"])(
    "stops when the %s check tested other bytes",
    (check) => {
      const fixture = createFixture();
      editEvidence(fixture, check, { tarballSha256: "f".repeat(64) });

      expectStopBeforeSubmission(
        fixture,
        new RegExp(`${check} check tested the tarball with SHA-256 f{64}, not [0-9a-f]{64}`),
      );
    },
  );

  it("stops when a release check did not record every browser engine", () => {
    const fixture = createFixture();
    editEvidence(fixture, "test-node-lts", { browsers: { ...BROWSERS, webkit: undefined } });

    expectStopBeforeSubmission(fixture, /test-node-lts check did not record a webkit version/);
  });

  it("stops when a release check did not pass every vector", () => {
    const fixture = createFixture();
    const vectors = { ...TESTS.vectors, keygen: { ...TESTS.vectors.keygen, "ML-DSA-65": 24 } };
    editEvidence(fixture, "test-node-22", { tests: { ...TESTS, vectors } });

    expectStopBeforeSubmission(fixture, /test-node-22 check did not pass the vectors of spec #21/);
  });

  it("stops when the tarball is not named for the release version", () => {
    const fixture = createFixture();
    const renamed = join(dirname(fixture.tarball), "ml-dsa-0.4.0.tgz");
    renameSync(fixture.tarball, renamed);
    fixture.env["RELEASE_TARBALL"] = renamed;

    expectStopBeforeSubmission(fixture, /absolute path of the tested ml-dsa-0\.5\.0\.tgz/);
  });

  it.each([
    ["BUILD_AUDIT", /Missing build audit evidence/],
    ["BROWSER_EVIDENCE", /Missing real-browser evidence/],
    ["BROWSER_MATRIX", /real-browser matrix must be one of/],
  ])("stops without the maintainer's %s evidence", (input, reason) => {
    const fixture = createFixture();
    fixture.env[input] = "";

    expectStopBeforeSubmission(fixture, reason);
  });

  it("stops when the run is not at the reviewed release commit", () => {
    const fixture = createFixture();
    fixture.env["GITHUB_SHA"] = "fedcba9876543210fedcba9876543210fedcba98";

    expectStopBeforeSubmission(fixture, /run SHA fedcba98\w+ is not the reviewed release commit/);
  });

  it.each([
    ["GITHUB_REF", "refs/heads/feature", /dispatched on main/],
    ["GITHUB_EVENT_NAME", "push", /maintainer dispatch/],
    [
      "GITHUB_WORKFLOW_REF",
      "inkryptapp/ml-dsa/.github/workflows/other.yml@refs/heads/main",
      /must use inkryptapp\/ml-dsa\/.github\/workflows\/release.yml/,
    ],
    ["RELEASE_VERSION", "0.5.0-rc.1", /release version x.y.z/],
  ])("stops when %s is %s", (name, value, reason) => {
    const fixture = createFixture();
    fixture.env[name] = value;

    expectStopBeforeSubmission(fixture, reason);
  });

  it("refuses to submit from a re-run, which must start over after inspecting pending stages", () => {
    const fixture = createFixture();
    fixture.env["GITHUB_RUN_ATTEMPT"] = "2";

    expectStopBeforeSubmission(fixture, /re-run cannot submit.*Inspect pending stages/);
  });

  it("refuses to submit until the maintainer confirms pending stages and the registry were inspected", () => {
    const fixture = createFixture();
    fixture.env["REGISTRY_CHECKED"] = "false";

    expectStopBeforeSubmission(fixture, /Inspect pending stages and the public registry/);
  });

  it.each(["NODE_AUTH_TOKEN", "NPM_TOKEN", "npm_config_//registry.npmjs.org/:_authToken"])(
    "refuses an npm token in %s, so OIDC has no fallback",
    (name) => {
      const fixture = createFixture();
      fixture.env[name] = "npm_secret";

      expectStopBeforeSubmission(fixture, /OIDC only/);
    },
  );

  it("stops on npm older than 11.15.0", () => {
    const fixture = createFixture();
    fixture.scenario.version = "11.14.2";

    expectStopBeforeSubmission(fixture, /npm 11.14.2 is older than 11.15.0/);
  });

  it("stops when the npm CLI does not support the running Node.js", () => {
    const fixture = createFixture();
    fixture.scenario.engines = "^20.17.0 || >=99.0.0";

    expectStopBeforeSubmission(fixture, /supports Node.js \^20.17.0 \|\| >=99.0.0, not v/);
  });

  it("runs npm beside the tarball with an empty npm configuration", () => {
    const fixture = createFixture();

    fixture.run("stage.ts");

    const publish = fixture.calls().find((call) => call.args[0] === "stage");
    expect(publish?.cwd).toBe(realpathSync(dirname(fixture.tarball)));
    expect(readFileSync(publish?.userconfig ?? "", "utf8")).toBe("");
    expect(readFileSync(publish?.globalconfig ?? "", "utf8")).toBe("");
  });

  describe("after npm was invoked", () => {
    function stage(fixture: Fixture) {
      const result = fixture.run("stage.ts");
      expect(commands(fixture).filter((command) => command === "stage publish")).toHaveLength(1);
      return result;
    }

    it("treats a failed npm command as an uncertain outcome and forbids a blind retry", () => {
      const fixture = createFixture();
      fixture.scenario.answers["stage publish"] = {
        status: 1,
        stderr: "npm error code ETIMEDOUT\n",
      };

      const result = stage(fixture);

      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/outcome is uncertain.*Do not re-run this job/s);
      expect(readRecord(fixture)).toMatchObject({
        tarball: { sha256: fixture.sha256 },
        stage: { outcome: "uncertain" },
      });
    });

    it("treats success without a stage ID as an uncertain outcome", () => {
      const fixture = createFixture();
      fixture.scenario.answers["stage publish"] = { stdout: "{}" };

      const result = stage(fixture);

      expect(result.status).toBe(1);
      expect(readRecord(fixture)).toMatchObject({ stage: { outcome: "uncertain" } });
    });

    it("requires rejecting a stage whose bytes differ from the tested tarball", () => {
      const fixture = createFixture();
      fixture.scenario.stagedIntegrity = "sha512-c3Vic3RpdHV0ZWQ=";

      const result = stage(fixture);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`Reject stage ${STAGE_ID}`);
      expect(readRecord(fixture)).toMatchObject({
        stage: { outcome: "inconsistent", id: STAGE_ID },
      });
    });

    it("requires rejecting a stage without provenance signing evidence", () => {
      const fixture = createFixture();
      fixture.scenario.answers["stage publish"] = { stdout: stagedOutput() };

      const result = stage(fixture);

      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/no provenance transparency log entry/);
      expect(readRecord(fixture)).toMatchObject({
        stage: { outcome: "inconsistent", id: STAGE_ID },
      });
    });
  });
});
