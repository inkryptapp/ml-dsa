import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { createFixture, createRepository } from "./harness.ts";

const root = join(import.meta.dirname, "..", "..");

/** A repository and the notes that the script writes for a release of one of its commits. */
function project() {
  const fixture = createFixture();
  const repository = createRepository(fixture);
  return {
    ...repository,
    /** Generates the notes of `version` at `commit`, or the script's failure. */
    notes(commit: string, version: string): string {
      const output = join(fixture.dir, "notes.md");
      const result = fixture.run("notes.ts", [version, commit, output], repository.checkout);
      expect(result.status, result.stderr).toBe(0);
      return readFileSync(output, "utf8").trim();
    },
  };
}

// The fixture's fakes are Unix shebang scripts. The announcing workflow runs on Ubuntu.
// Each test starts many processes, which take seconds on a busy machine.
describe.skipIf(process.platform === "win32")(
  "generating the release notes",
  { timeout: 30_000 },
  () => {
    it("covers the whole history through the recorded commit for the first release", () => {
      const { commit, notes } = project();
      commit("docs: establish the project");
      commit("feat: derive public keys");
      const released = commit("fix(wasm): keep the stack aligned (#7)");
      commit("feat: added after the release commit");

      expect(notes(released, "0.5.0")).toBe(`## Features

- derive public keys

## Bug fixes

- **wasm:** keep the stack aligned (#7)

## Documentation

- establish the project`);
    });

    it("starts after the previous release tag, which is the highest version in the history", () => {
      const { commit, git, notes } = project();
      for (const version of ["0.9.0", "0.10.0"]) {
        git("tag", `v${version}`, commit(`feat: work of ${version}`));
      }
      git("tag", "v1.0.0-rc.1", commit("feat: work after the previous release"));
      const released = commit("fix: a later fix");
      git("tag", "v2.0.0", commit("feat: a release after this one"));

      expect(notes(released, "0.11.0")).toBe(`## Features

- work after the previous release

## Bug fixes

- a later fix`);
    });

    it("puts breaking changes first, with their explanation, and keeps them in their group", () => {
      const { commit, notes } = project();
      commit("fix: an ordinary fix");
      commit("feat(api)!: rename keygen");
      const released = commit(
        "refactor: drop the default export\n\nBody text.\n\nBREAKING CHANGE: import the named exports",
      );

      expect(notes(released, "0.5.0")).toBe(`## Breaking changes

- **api:** rename keygen
- drop the default export
  - import the named exports

## Features

- **api:** rename keygen

## Bug fixes

- an ordinary fix

## Refactoring

- drop the default export`);
    });

    it("shows every breaking footer of a pull request body, without the text that follows", () => {
      const { commit, notes } = project();
      const released = commit(`feat(api)!: export named functions (#70)

## Why

Consumers imported everything through one object.

BREAKING CHANGE: The default export is gone. Import the named functions,
such as \`keygen\`.

BREAKING CHANGE: \`verify\` throws for a long context.

It returned \`false\` before.

## Tests

- Ran \`pnpm test\`: all passed.

🤖 Generated with [Claude Code](https://claude.com/claude-code)`);

      expect(notes(released, "0.5.0")).toBe(`## Breaking changes

- **api:** export named functions (#70)
  - The default export is gone. Import the named functions,
    such as \`keygen\`.
  - \`verify\` throws for a long context.

## Features

- **api:** export named functions (#70)`);
    });

    it("keeps commits without a conventional type visible", () => {
      const { commit, notes } = project();
      commit("feat: derive public keys");
      const released = commit("Merge pull request #46 from inkryptapp/feat\n\nA body.");

      expect(notes(released, "0.5.0")).toContain(
        "## Other\n\n- Merge pull request #46 from inkryptapp/feat",
      );
    });

    it("ends the explanation of a breaking change at a blank line with CRLF or spaces", () => {
      const { commit, notes } = project();
      commit(
        "feat!: rename keygen\r\n\r\nBREAKING CHANGE: call keygen\r\n\r\n## Tests\r\n\r\nPassed.",
      );
      const released = commit("feat!: rename sign\n\nBREAKING CHANGE: call sign\n  \n## Tests");

      expect(notes(released, "0.5.0")).toBe(`## Breaking changes

- rename keygen
  - call keygen
- rename sign
  - call sign

## Features

- rename keygen
- rename sign`);
    });

    it("does not take a word that starts like a type for that type", () => {
      const { commit, notes } = project();
      commit("fix typo");
      const released = commit("circular dependencies");

      expect(notes(released, "0.5.0")).toBe("## Other\n\n- fix typo\n- circular dependencies");
    });

    it("gives the same notes when an earlier attempt already created the tag", () => {
      const { commit, git, notes } = project();
      git("tag", "v0.4.0", commit("feat: work of 0.4.0"));
      const released = commit("feat: work of 0.5.0");
      const before = notes(released, "0.5.0");
      git("tag", "v0.5.0", released);

      expect(notes(released, "0.5.0")).toBe(before);
      expect(before).toBe("## Features\n\n- work of 0.5.0");
    });
  },
);

describe.skipIf(process.platform === "win32")(
  "suggesting the next version",
  { timeout: 30_000 },
  () => {
    it.each([
      ["0.5.0 for the first release", undefined, "feat: derive public keys", "v0.5.0"],
      ["a minor bump for a breaking 0.x change", "v0.5.0", "feat!: rename keygen", "v0.6.0"],
      ["a patch bump for a fix", "v0.5.0", "fix: keep the stack aligned", "v0.5.1"],
      ["a major bump for a breaking change from 1.0.0", "v1.0.0", "feat!: rename keygen", "v2.0.0"],
    ])("suggests %s", (_, released, change, suggestion) => {
      const { checkout, commit, git } = project();
      if (released !== undefined) {
        git("tag", released, commit("feat: released work"));
      }
      commit(change);

      // As docs/releasing.md tells the author of a version PR.
      const suggested = execFileSync(
        join(root, "node_modules", ".bin", "git-cliff"),
        ["--config", join(root, "cliff.toml"), "--bumped-version"],
        { cwd: checkout, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      );

      expect(suggested.trim()).toBe(suggestion);
    });
  },
);
