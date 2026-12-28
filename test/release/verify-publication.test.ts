import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  ATTESTATIONS_URL,
  type Fixture,
  PROVENANCE_BUNDLE,
  RELEASE_SHA,
  RUN_ID,
  commands,
  createFixture,
  makeTarball,
  provenance,
  publicView,
  publish,
  verifiedOutput,
} from "./harness.ts";

/** A run whose stage a maintainer approved and npm published. */
function publishedRun(): Fixture {
  const fixture = createFixture();
  publish(fixture);
  fixture.env["GITHUB_OUTPUT"] = join(fixture.dir, "output");
  return fixture;
}

/** A published run whose record differs from the one that the staging job wrote. */
function changeRecord(change: object): Fixture {
  const fixture = publishedRun();
  const record: object = JSON.parse(readFileSync(fixture.record, "utf8"));
  writeFileSync(fixture.record, JSON.stringify({ ...record, ...change }));
  return fixture;
}

function verify(fixture: Fixture, run = RUN_ID) {
  return fixture.run("verify-publication.ts", [fixture.record, run]);
}

// The fake npm and gh are Unix shebang scripts found through PATH. The workflow runs on Ubuntu.
// Each test starts many processes, which take seconds on a busy machine.
describe.skipIf(process.platform === "win32")(
  "verifying the publication",
  { timeout: 30_000 },
  () => {
    it("traces the public version to the tested tarball, commit and run", () => {
      const fixture = publishedRun();
      const before = fixture.calls().length;

      const result = verify(fixture);

      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(join(fixture.dir, "output"), "utf8")).toBe(
        `version=0.5.0\ncommit=${RELEASE_SHA}\n`,
      );
      expect(result.stdout).toContain("ml-dsa@0.5.0");
      expect(result.stdout).toContain(RELEASE_SHA);
      expect(result.stdout).toContain(fixture.sha256);
      const calls = fixture.calls().slice(before);
      expect(calls.map(({ args }) => args.slice(0, 2))).toEqual([
        ["view", "ml-dsa@0.5.0"],
        ["pack", "ml-dsa@0.5.0"],
      ]);
      for (const { args } of calls) {
        expect(args).toContain("--registry=https://registry.npmjs.org/");
      }
      // gh checks the signature of npm's provenance bundle over the bytes that npm serves.
      const [[command, subcommand, tarball = "", ...options] = []] = fixture.ghCalls();
      expect([command, subcommand]).toEqual(["attestation", "verify"]);
      expect(readFileSync(tarball).equals(readFileSync(fixture.tarball))).toBe(true);
      const bundle = options[options.indexOf("--bundle") + 1] ?? "";
      expect(JSON.parse(readFileSync(bundle, "utf8"))).toEqual(PROVENANCE_BUNDLE);
      expect(options.join(" ")).toContain("--repo inkryptapp/ml-dsa");
      expect(options).toContain("--deny-self-hosted-runners");
    });

    it("accepts a published release whose recorded results predate today's rules for the checks", () => {
      const fixture = changeRecord({
        checks: [
          { check: "quality", node: "v26.4.0" },
          { check: "test-node-20", node: "v20.19.0", tests: { passed: 12, skipped: [] } },
        ],
      });

      const result = verify(fixture);

      expect(result.status, result.stderr).toBe(0);
    });

    it("never passes npm a version that names another source, such as a Git repository", () => {
      const fixture = changeRecord({ version: "git+https://example.com/other.git" });
      const before = fixture.calls().length;

      const result = verify(fixture);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("is not a release version x.y.z");
      expect(fixture.calls()).toHaveLength(before);
    });

    describe("while npm has not shown the evidence", () => {
      /** Requires a stop that says to wait, before anything was judged as wrong. */
      function expectPending(fixture: Fixture, reason: string): void {
        const result = verify(fixture);

        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(/^Pending: /m);
        expect(result.stderr).toContain(reason);
        expect(result.stderr).not.toMatch(/Mismatch|Unverifiable/);
        expect(result.stdout).toBe("");
        expect(existsSync(join(fixture.dir, "output"))).toBe(false);
        expect(fixture.ghCalls()).toEqual([]);
      }

      it.each(["E404", "ETIMEDOUT"])("waits when npm view fails with %s", (code) => {
        const fixture = publishedRun();
        const stderr = `npm error code ${code}\n`;
        fixture.scenario.answers["view"] = {
          status: 1,
          stdout: JSON.stringify({ error: { code } }),
          stderr,
        };

        expectPending(fixture, stderr);
      });

      it("waits when the public tarball cannot be downloaded yet", () => {
        const fixture = publishedRun();
        const stderr = "npm error code E404\n";
        fixture.scenario.answers["pack"] = { status: 1, stderr };

        expectPending(fixture, stderr);
      });

      it("waits when npm serves no attestations", () => {
        const fixture = publishedRun();
        fixture.scenario.responses[ATTESTATIONS_URL] = { status: 404, body: "{}" };

        expectPending(fixture, "status 404");
      });

      it("waits when the attestations cannot be fetched", () => {
        const fixture = publishedRun();
        fixture.scenario.responses = {};

        expectPending(fixture, "fetch failed");
      });

      it("waits when npm serves only its own publish attestation", () => {
        const fixture = publishedRun();
        const [publishAttestation] = JSON.parse(
          fixture.scenario.responses[ATTESTATIONS_URL]?.body ?? "",
        ).attestations;
        fixture.scenario.responses[ATTESTATIONS_URL] = {
          status: 200,
          body: JSON.stringify({ attestations: [publishAttestation] }),
        };

        expectPending(fixture, "no provenance attestation");
      });

      it("waits when the provenance entry has no bundle", () => {
        const fixture = publishedRun();
        fixture.scenario.responses[ATTESTATIONS_URL] = {
          status: 200,
          body: JSON.stringify({
            attestations: [{ predicateType: "https://slsa.dev/provenance/v1" }],
          }),
        };

        expectPending(fixture, "no provenance attestation");
      });
    });

    describe("when the evidence contradicts the record", () => {
      function expectMismatch(fixture: Fixture, reason: RegExp): void {
        const result = verify(fixture);

        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(reason);
        expect(result.stderr).toMatch(/Do not tag or announce/);
        expect(result.stderr).not.toMatch(/Pending|Unverifiable/);
        expect(result.stdout).toBe("");
        expect(existsSync(join(fixture.dir, "output"))).toBe(false);
      }

      it("stops when latest names another version", () => {
        const fixture = publishedRun();
        fixture.scenario.answers["view"] = { stdout: JSON.stringify(publicView(fixture, "0.4.0")) };

        expectMismatch(fixture, /^Mismatch: the latest dist-tag is 0\.4\.0, not 0\.5\.0$/m);
      });

      it("stops when npm reports another integrity, even if the download fails", () => {
        const fixture = publishedRun();
        const view = { ...publicView(fixture), dist: { integrity: "sha512-b3RoZXI=" } };
        fixture.scenario.answers["view"] = { stdout: JSON.stringify(view) };
        fixture.scenario.answers["pack"] = { status: 1 };

        expectMismatch(fixture, /^Mismatch: the integrity npm reports is sha512-b3RoZXI=, not /m);
      });

      it("stops when the public bytes are not the tested and staged tarball", () => {
        const fixture = publishedRun();
        const other = makeTarball(
          join(fixture.dir, "other", "ml-dsa-0.5.0.tgz"),
          { name: "ml-dsa", version: "0.5.0" },
          "export const substituted = true;\n",
        );
        fixture.scenario.answers["pack"] = { download: other };

        expectMismatch(
          fixture,
          new RegExp(
            `^Mismatch: the SHA-256 of the public tarball is [0-9a-f]{64}, not ${fixture.sha256}$`,
            "m",
          ),
        );
      });

      it("stops when npm itself rejects the bytes it downloads", () => {
        const fixture = publishedRun();
        fixture.scenario.answers["pack"] = {
          status: 1,
          stdout: JSON.stringify({ error: { code: "EINTEGRITY" } }),
        };

        expectMismatch(fixture, /^Mismatch: npm serves other bytes/m);
      });

      it.each([
        ["sourceRepositoryURI", "https://github.com/other/ml-dsa", "repository"],
        ["sourceRepositoryDigest", "f".repeat(40), "commit"],
        [
          "buildSignerURI",
          "https://github.com/inkryptapp/ml-dsa/.github/workflows/release.yml@refs/heads/other",
          "workflow",
        ],
        [
          "runInvocationURI",
          "https://github.com/inkryptapp/ml-dsa/actions/runs/111/attempts/1",
          "run",
        ],
      ])("stops when the provenance has the %s %s", (field, value, name) => {
        const fixture = publishedRun();
        const claims = provenance(fixture);
        Object.assign(claims.certificate, { [field]: value });
        fixture.scenario.answers["attestation verify"] = { stdout: verifiedOutput(claims) };

        expectMismatch(
          fixture,
          new RegExp(`^Mismatch: the attested ${name} is ${value}, not `, "m"),
        );
      });

      it.each([
        ["package", { name: "pkg:npm/ml-dsa@0.4.0" }],
        ["SHA-512", { digest: { sha512: "f".repeat(128) } }],
      ])("stops when the provenance names another %s", (name, change) => {
        const fixture = publishedRun();
        const claims = provenance(fixture);
        Object.assign(claims.subject, change);
        fixture.scenario.answers["attestation verify"] = { stdout: verifiedOutput(claims) };

        expectMismatch(fixture, new RegExp(`^Mismatch: the attested ${name} is `, "m"));
      });
    });

    it("stops without calling it a mismatch when gh cannot verify the provenance", () => {
      const fixture = publishedRun();
      const stderr = 'Error: verifying with issuer "sigstore.dev"\n';
      fixture.scenario.answers["attestation verify"] = { status: 1, stderr };

      const result = verify(fixture);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(stderr);
      expect(result.stderr).toMatch(/^Unverifiable: /m);
      expect(result.stderr).not.toMatch(/Pending|Mismatch/);
    });

    describe("before it contacts npm", () => {
      function expectRefusal(fixture: Fixture, reason: RegExp, run = RUN_ID): void {
        const before = commands(fixture).length;

        const result = verify(fixture, run);

        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(reason);
        expect(commands(fixture)).toHaveLength(before);
      }

      it("refuses the record of another run", () => {
        expectRefusal(publishedRun(), /record belongs to run 987654321, not 111/, "111");
      });

      it("refuses a run that did not record a staged submission", () => {
        const fixture = changeRecord({ stage: { outcome: "uncertain", detail: "npm failed" } });

        expectRefusal(
          fixture,
          /outcome is uncertain: npm failed.*Do not approve or announce.*never publish it again/s,
        );
      });
    });
  },
);
