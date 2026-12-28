// Guards what the workflows may do and what they require. The text checks are deliberately literal:
// any change to these lines should be a reviewed decision, so the test fails and points to it.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const github = join(import.meta.dirname, "..", "..", ".github");
const read = (...path: string[]) => readFileSync(join(github, ...path), "utf8");
const release = read("workflows", "release.yml");
const announce = read("workflows", "announce.yml");
const checks = read("workflows", "checks.yml");
const ci = read("workflows", "ci.yml");
const prTitle = read("workflows", "pr-title.yml");

/** The lines of one job, from its key to the next job. */
function job(name: string, text = release): string {
  const start = text.indexOf(`\n  ${name}:\n`);
  expect(start, `job ${name}`).toBeGreaterThan(0);
  const end = text.slice(start + 1).search(/\n {2}[a-z-]+:\n/);
  return end === -1 ? text.slice(start) : text.slice(start, start + 1 + end);
}

/** The keys of all jobs. */
const jobs = (text: string) =>
  [...text.slice(text.indexOf("\njobs:\n")).matchAll(/\n {2}([a-z-]+):(?=\n)/g)].map(
    ([, key]) => key,
  );

describe("the release workflow", () => {
  it("runs only when a maintainer dispatches it", () => {
    expect(release).toMatch(/\non:\n {2}workflow_dispatch:\n/);
    expect(release).not.toMatch(/\n {2}(push|pull_request\w*|schedule|workflow_run|release):/);
  });

  it("grants no permission by default and id-token only to the staging job", () => {
    expect(release).toContain("\npermissions: {}\n");
    expect(job("stage")).toContain(
      "    environment: npm-stage\n    permissions:\n      contents: read\n      id-token: write\n",
    );
    expect(release.match(/environment:/g)).toHaveLength(1);
    expect(release.match(/[\w-]+: write\b/g)).toEqual(["id-token: write"]);
  });

  it("never publishes directly, manages dist-tags, tags, releases or uses a token", () => {
    for (const forbidden of [
      /npm publish/,
      /npm dist-tag/,
      /npm stage approve/,
      /git tag/,
      /gh release/,
      /secrets\./,
      /NODE_AUTH_TOKEN|NPM_TOKEN/,
      /registry-url:/,
      /contents: write/,
    ]) {
      expect(release).not.toMatch(forbidden);
    }
  });

  it("stages only after a confirmed dispatch and every shared check, on the tarball they tested", () => {
    expect(jobs(release)).toEqual(["confirm", "checks", "stage"]);
    expect(job("confirm")).toContain("run: node scripts/release/confirm.ts");
    expect(job("checks")).toContain("    needs: confirm\n");
    expect(job("checks")).toContain("    uses: ./.github/workflows/checks.yml\n");
    expect(job("stage")).toContain("    needs: [confirm, checks]\n");
    // A job condition such as always() would let the job start after a failed check.
    expect(release).not.toMatch(/\n {4}if:/);
    expect(job("stage")).toContain(
      "RELEASE_TARBALL: ${{ runner.temp }}/release/${{ needs.checks.outputs.file }}",
    );
    expect(job("stage")).toContain("RELEASE_SHA256: ${{ needs.checks.outputs.sha256 }}");
    expect(release).not.toMatch(/npm pack|scripts\/package\/build/);
  });
});

describe("the announcing workflow", () => {
  it("runs only when a maintainer dispatches it", () => {
    const triggers = announce.slice(
      announce.indexOf("\non:\n"),
      announce.indexOf("\npermissions:"),
    );
    expect(triggers.match(/\n {2}\w+:/g)).toEqual(["\n  workflow_dispatch:"]);
  });

  it("can write only to the repository, only in the job that follows the verification", () => {
    expect(announce).toContain("\npermissions: {}\n");
    expect(jobs(announce)).toEqual(["verify", "announce"]);
    expect(job("verify", announce)).toContain(
      "    if: github.ref == 'refs/heads/main'\n    runs-on: ubuntu-24.04\n    permissions:\n      contents: read\n      actions: read\n",
    );
    expect(job("announce", announce)).toContain(
      "    needs: verify\n    runs-on: ubuntu-24.04\n    permissions:\n      contents: write\n    steps:\n",
    );
    // Without id-token and secrets, no job can publish to npm.
    expect(announce.match(/[\w-]+: write\b/g)).toEqual(["contents: write"]);
    expect(announce).not.toMatch(/secrets\.|NODE_AUTH_TOKEN|NPM_TOKEN|registry-url:|npm publish/);
    // Another condition or a tolerated failure could let the announcement follow a failed
    // verification.
    expect(announce.match(/\bif:.*$/gm)).toEqual(["if: github.ref == 'refs/heads/main'"]);
    expect(announce).not.toContain("continue-on-error");
  });

  it("verifies the record of the given run before any dependency is installed", () => {
    const verify = job("verify", announce);
    const steps = [
      "name: release-record\n          run-id: ${{ inputs.run-id }}",
      "id: publication\n        run: >-\n          node scripts/release/verify-publication.ts",
      "pnpm/action-setup@",
      "pnpm install",
      "node scripts/release/notes.ts",
      "name: release-notes",
    ].map((step) => verify.indexOf(step));
    expect(steps).not.toContain(-1);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
  });

  it("hands the verified identity on as job outputs, and only the notes as a file", () => {
    expect(job("verify", announce)).toContain(
      "    outputs:\n      version: ${{ steps.publication.outputs.version }}\n      commit: ${{ steps.publication.outputs.commit }}\n",
    );
    expect(announce).toContain("          path: ${{ runner.temp }}/notes.md\n");
    const announcing = job("announce", announce);
    expect(announcing).toContain("VERSION: ${{ needs.verify.outputs.version }}");
    expect(announcing).toContain("COMMIT: ${{ needs.verify.outputs.commit }}");
    expect(announcing).not.toContain("release-record");
  });

  it("announces the verified release alone, so a retry never contacts npm", () => {
    const announcing = job("announce", announce);
    expect(announcing).toContain("          name: release-notes\n");
    expect(announcing).toContain("node scripts/release/announce.ts");
    expect(announcing).not.toMatch(/npm|inputs\.|run-id:/);
  });
});

describe("the shared checks", () => {
  it("run only when another workflow calls them, with read access alone", () => {
    const triggers = checks.slice(checks.indexOf("\non:\n"), checks.indexOf("\npermissions:\n"));
    expect(triggers.match(/\n {2}\w+:/g)).toEqual(["\n  workflow_call:"]);
    expect(checks.match(/permissions:\n( +\S.*\n)+/g)).toEqual([
      "permissions:\n  contents: read\n",
    ]);
    expect(checks).not.toMatch(/secrets\.|environment:/);
  });

  it("pack once and hand the same file to every check of the package", () => {
    expect(jobs(checks)).toEqual(["pack", "quality", "wasm", "test"]);
    expect(checks.match(/npm pack/g)).toHaveLength(1);
    expect(job("pack", checks)).toContain("npm pack");
    expect(job("wasm", checks)).toContain(
      'run: node scripts/wasm/main.ts verify --tarball "$RUNNER_TEMP/release/$FILE"',
    );
    expect(job("test", checks)).toContain(
      "ML_DSA_TARBALL: ${{ runner.temp }}/release/${{ needs.pack.outputs.file }}",
    );
  });

  it("run the full suite on Node.js 22 and the active LTS release and judge its report", () => {
    const test = job("test", checks);
    expect(test).toContain('- node: "22"\n            check: test-node-22\n');
    expect(test).toContain("- node: lts/*\n            check: test-node-lts\n");
    expect(test).toContain(
      'run: pnpm test --reporter=default --reporter=json --outputFile.json="$RUNNER_TEMP/vitest.json"',
    );
    expect(test).toContain('--report "$RUNNER_TEMP/vitest.json"');
  });

  it("cannot pass over a failed or skipped step or job", () => {
    expect(checks).not.toContain("continue-on-error");
    // A failed suite is still reconciled, to name missing vectors. Its job has failed by then, so
    // the upload of the evidence is skipped.
    expect(checks.match(/\bif:.*$/gm)).toEqual([
      "if: ${{ !cancelled() && steps.suite.outcome != 'skipped' }}",
    ]);
  });
});

describe("the merge gate", () => {
  it("runs the shared checks on every pull request and push to main", () => {
    expect(ci).toContain("\non:\n  pull_request:\n  push:\n    branches: [main]\n");
    expect(job("checks", ci)).toContain("    uses: ./.github/workflows/checks.yml\n");
  });

  it("always runs and judges the result and the evidence of the checks", () => {
    const required = job("required", ci);
    expect(required).toContain("    needs: checks\n    if: always()\n");
    expect(required).toContain('run: node scripts/release/gate.ts "$RUNNER_TEMP/evidence"');
    expect(required).toContain("CHECKS_RESULT: ${{ needs.checks.result }}");
    expect(required).toContain("TARBALL_SHA256: ${{ needs.checks.outputs.sha256 }}");
    expect(ci).not.toContain("continue-on-error");
  });

  it("is what the ruleset for main requires, with the title check, from GitHub Actions", () => {
    const ruleset: unknown = JSON.parse(read("rulesets", "main.json"));
    // The app ID of GitHub Actions, so that no other app or commit status can satisfy a check.
    const integration_id = 15368;

    expect(ruleset).toMatchObject({
      target: "branch",
      enforcement: "active",
      bypass_actors: [],
      conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
      rules: [
        { type: "deletion" },
        { type: "non_fast_forward" },
        { type: "pull_request", parameters: { allowed_merge_methods: ["squash"] } },
        {
          type: "required_status_checks",
          parameters: {
            required_status_checks: [
              { context: "Required checks", integration_id },
              { context: "Conventional Commits title", integration_id },
            ],
          },
        },
      ],
    });
    expect(job("required", ci)).toContain("\n    name: Required checks\n");
    expect(job("conventional-commits", prTitle)).toContain(
      "\n    name: Conventional Commits title\n",
    );
  });
});

describe.each([
  ["release.yml", release],
  ["announce.yml", announce],
  ["checks.yml", checks],
  ["ci.yml", ci],
])("%s", (_, workflow) => {
  it("checks out the SHA of the run in every job, even after main moves", () => {
    const checkouts = workflow.match(/uses: actions\/checkout@/g) ?? [];
    const pinned = workflow.match(/\n {10}ref: \$\{\{ github\.sha \}\}\n/g) ?? [];
    expect(checkouts.length).toBeGreaterThan(0);
    expect(pinned.length).toBe(checkouts.length);
  });

  it("passes expressions to run steps only through the environment", () => {
    // A run block is its `run:` line and every following line indented deeper than the key.
    const lines = workflow.split("\n");
    const runs = lines.flatMap((line, index) => {
      const key = /^( *)(?:- )?run: /.exec(line);
      if (key === null) {
        return [];
      }
      const indent = line.indexOf("run:");
      const rest = lines.slice(index + 1);
      const end = rest.findIndex((next) => next.search(/\S/) <= indent);
      return [[line, ...rest.slice(0, end === -1 ? rest.length : end)].join("\n")];
    });
    expect(runs.length).toBeGreaterThan(0);
    for (const run of runs) {
      expect(run).not.toContain("${{");
    }
  });

  it("restores nothing from a cache", () => {
    expect(workflow).not.toMatch(/\bcache:|actions\/cache/);
  });
});
