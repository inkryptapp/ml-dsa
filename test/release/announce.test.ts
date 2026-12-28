import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  type Fixture,
  RUN_ID,
  type Repository,
  commands,
  createFixture,
  createRepository,
  publicView,
  publish,
} from "./harness.ts";

interface Release {
  fixture: Fixture;
  repository: Repository;
  /** The recorded release commit. `main` has moved past it. */
  released: string;
  notes: string;
  announce(): ReturnType<Fixture["run"]>;
}

/**
 * A published release that passed the `verify` job, which left the version, the commit and the notes
 * for the `announce` job. `previous` prepares the history before the release commit.
 */
function verifiedRelease(previous?: (repository: Repository) => void): Release {
  const fixture = createFixture();
  const repository = createRepository(fixture);
  repository.commit("feat: derive public keys");
  previous?.(repository);
  const released = repository.commit("fix: keep the stack aligned");
  repository.commit("feat: merged while the stage waited for approval");
  publish(fixture, released);
  const notes = join(fixture.dir, "notes.md");
  const output = join(fixture.dir, "output");
  fixture.env["GITHUB_OUTPUT"] = output;
  const run = (script: string, ...args: string[]) => {
    const result = fixture.run(script, args, repository.checkout);
    expect(result.status, result.stderr).toBe(0);
  };
  run("verify-publication.ts", fixture.record, RUN_ID);
  const outputs = new Map(
    readFileSync(output, "utf8")
      .split("\n")
      .map((line) => {
        const [name = "", value = ""] = line.split("=");
        return [name, value];
      }),
  );
  const version = outputs.get("version") ?? "";
  const commit = outputs.get("commit") ?? "";
  run("notes.ts", version, commit, notes);
  fixture.scenario.answers["release view"] = { status: 1, stderr: "release not found\n" };
  fixture.scenario.answers["release create"] = {
    stdout: "https://github.com/inkryptapp/ml-dsa/releases/tag/v0.5.0\n",
  };
  return {
    fixture,
    repository,
    released,
    notes,
    announce: () => fixture.run("announce.ts", [version, commit, notes], repository.checkout),
  };
}

/** The `gh release create` commands that ran. */
const created = ({ fixture }: Release) =>
  fixture.ghCalls().filter((args) => args.slice(0, 2).join(" ") === "release create");

function expectStop(release: Release, reason: RegExp): void {
  const result = release.announce();

  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(reason);
  expect(created(release)).toEqual([]);
}

/** Makes the remote run `script` on each push. */
function installHook({ repository }: Release, name: string, script: string): void {
  const path = join(repository.remote, "hooks", name);
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
}

// The fake npm and gh are Unix shebang scripts found through PATH. The workflow runs on Ubuntu.
// Each test starts many processes, which take seconds on a busy machine.
describe.skipIf(process.platform === "win32")(
  "announcing a verified release",
  { timeout: 30_000 },
  () => {
    it("tags the recorded commit of the first release, not the head of main, and releases it", () => {
      const release = verifiedRelease();
      const { repository, released, notes } = release;

      const result = release.announce();

      expect(result.status, result.stderr).toBe(0);
      expect(repository.remoteTag("v0.5.0")).toBe(released);
      expect(created(release)).toEqual([
        [
          "release",
          "create",
          "v0.5.0",
          "--repo",
          "inkryptapp/ml-dsa",
          "--verify-tag",
          "--title",
          "v0.5.0",
          "--notes-file",
          notes,
        ],
      ]);
      const text = readFileSync(notes, "utf8");
      expect(text).toContain("derive public keys");
      expect(text).toContain("keep the stack aligned");
      expect(text).not.toContain("merged while the stage waited");
    });

    it("announces a later release with only the changes since the previous one", () => {
      const release = verifiedRelease(({ git }) => {
        git("tag", "v0.4.0");
        git("push", "--quiet", "origin", "v0.4.0");
      });

      const result = release.announce();

      expect(result.status, result.stderr).toBe(0);
      expect(release.repository.remoteTag("v0.5.0")).toBe(release.released);
      expect(created(release)).toHaveLength(1);
      expect(readFileSync(release.notes, "utf8").trim()).toBe(
        "## Bug fixes\n\n- keep the stack aligned",
      );
    });

    it.each([
      ["lightweight", []],
      ["annotated", ["--annotate", "--message", "Release 0.5.0"]],
    ])("reuses a matching %s tag", (_, options) => {
      const release = verifiedRelease();
      const { git, remoteTag } = release.repository;
      git("tag", ...options, "v0.5.0", release.released);
      git("push", "--quiet", "origin", "v0.5.0");
      const before = remoteTag("v0.5.0");

      const result = release.announce();

      expect(result.status, result.stderr).toBe(0);
      expect(remoteTag("v0.5.0")).toBe(before);
      expect(created(release)).toHaveLength(1);
    });

    it.each([
      ["lightweight", []],
      ["annotated", ["--annotate", "--message", "Release 0.5.0"]],
    ])("stops on a conflicting %s tag and leaves it alone", (_, options) => {
      const release = verifiedRelease();
      const { git, remoteTag } = release.repository;
      git("tag", ...options, "v0.5.0", "main");
      git("push", "--quiet", "origin", "v0.5.0");
      const before = remoteTag("v0.5.0");

      expectStop(release, new RegExp(`v0.5.0 resolves to [0-9a-f]{40}, not .*${release.released}`));
      expect(remoteTag("v0.5.0")).toBe(before);
    });

    it("stops when the remote tag does not resolve to the recorded commit after the push", () => {
      const release = verifiedRelease();
      installHook(release, "post-receive", "git update-ref refs/tags/v0.5.0 refs/heads/main");

      expectStop(release, /v0.5.0 resolves to [0-9a-f]{40}, not /);
    });

    it("stops with Git's error when the remote refuses the tag", () => {
      const release = verifiedRelease();
      installHook(release, "pre-receive", "echo 'without workflows permission' >&2; exit 1");

      expectStop(release, /without workflows permission.*Cannot create the tag v0.5.0/s);
    });

    it("does not take an unreachable remote for a missing tag", () => {
      const release = verifiedRelease();
      rmSync(release.repository.remote, { recursive: true });

      expectStop(release, /Cannot read the remote tag v0.5.0/);
    });

    describe("retried after a partial GitHub failure", () => {
      it("releases the verified commit without contacting npm again", () => {
        const release = verifiedRelease();
        const { fixture, repository, released } = release;
        const create = fixture.scenario.answers["release create"] ?? {};
        fixture.scenario.answers["release create"] = { status: 1, stderr: "HTTP 502\n" };
        const npmCalls = commands(fixture).length;

        const failed = release.announce();

        expect(failed.status).toBe(1);
        expect(failed.stderr).toMatch(/HTTP 502.*Re-run the failed job/s);
        expect(repository.remoteTag("v0.5.0")).toBe(released);

        // Meanwhile main moves on and a later version takes `latest`.
        repository.commit("feat: merged after the failure");
        fixture.scenario.answers["view"] = { stdout: JSON.stringify(publicView(fixture, "0.6.0")) };
        fixture.scenario.answers["release create"] = create;

        const retried = release.announce();

        expect(retried.status, retried.stderr).toBe(0);
        expect(repository.remoteTag("v0.5.0")).toBe(released);
        const [first, second] = created(release);
        expect(second).toEqual(first);
        expect(commands(fixture)).toHaveLength(npmCalls);
      });

      it("leaves a release alone that was published despite the reported failure", () => {
        const release = verifiedRelease();
        const url = "https://github.com/inkryptapp/ml-dsa/releases/tag/v0.5.0";
        release.fixture.scenario.answers["release view"] = {
          stdout: JSON.stringify({ isDraft: false, url }),
        };

        const result = release.announce();

        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain(url);
        expect(created(release)).toEqual([]);
      });

      it("stops on a draft, which is not an announcement", () => {
        const release = verifiedRelease();
        release.fixture.scenario.answers["release view"] = {
          stdout: JSON.stringify({ isDraft: true, url: "https://github.com/draft" }),
        };

        expectStop(release, /draft release of v0.5.0/);
      });

      it("does not take an unreadable release for a missing one", () => {
        const release = verifiedRelease();
        release.fixture.scenario.answers["release view"] = { status: 1, stderr: "HTTP 401\n" };

        expectStop(release, /HTTP 401.*Cannot read the GitHub Release v0.5.0/s);
      });
    });
  },
);
