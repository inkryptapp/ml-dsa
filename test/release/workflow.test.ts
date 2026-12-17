// Guards the release workflow's authority. The text checks are deliberately literal: any change
// to these lines should be a reviewed decision, so the test fails and points to it.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const workflow = readFileSync(
  join(import.meta.dirname, "..", "..", ".github", "workflows", "release.yml"),
  "utf8",
);

/** The lines of one job, from its key to the next job. */
function job(name: string): string {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  expect(start, `job ${name}`).toBeGreaterThan(0);
  const end = workflow.slice(start + 1).search(/\n {2}[a-z-]+:\n/);
  return end === -1 ? workflow.slice(start) : workflow.slice(start, start + 1 + end);
}

describe("the release workflow", () => {
  it("runs only when a maintainer dispatches it", () => {
    expect(workflow).toMatch(/\non:\n {2}workflow_dispatch:\n/);
    expect(workflow).not.toMatch(/\n {2}(push|pull_request\w*|schedule|workflow_run|release):/);
  });

  it("grants no permission by default and id-token only to the staging job", () => {
    expect(workflow).toContain("\npermissions: {}\n");
    expect(job("stage")).toContain(
      "    environment: npm-stage\n    permissions:\n      contents: read\n      id-token: write\n",
    );
    expect(workflow.match(/environment:/g)).toHaveLength(1);
    expect(workflow.match(/[\w-]+: write\b/g)).toEqual(["id-token: write"]);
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
      expect(workflow).not.toMatch(forbidden);
    }
  });

  it("builds once and hands the same file to the tests and the staging job", () => {
    expect(workflow.match(/npm pack/g)).toHaveLength(1);
    expect(job("prepare")).toContain("npm pack");
    expect(job("test")).toContain(
      "ML_DSA_TARBALL: ${{ runner.temp }}/release/${{ needs.prepare.outputs.file }}",
    );
    expect(job("stage")).toContain("needs: [prepare, quality, wasm, test]");
    expect(job("stage")).toContain("RELEASE_SHA256: ${{ needs.prepare.outputs.sha256 }}");
  });

  it("checks out the dispatched SHA in every job, even after main moves", () => {
    const checkouts = workflow.match(/uses: actions\/checkout@/g) ?? [];
    const pinned = workflow.match(/\n {10}ref: \$\{\{ github\.sha \}\}\n/g) ?? [];
    expect(checkouts.length).toBe(5);
    expect(pinned.length).toBe(checkouts.length);
  });

  it("requires the test jobs' report to prove they installed the release tarball", () => {
    expect(job("test")).toContain(
      'run: pnpm test --reporter=default --reporter=json --outputFile.json="$RUNNER_TEMP/vitest.json"',
    );
    expect(job("test")).toContain('--report "$RUNNER_TEMP/vitest.json"');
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
    expect(runs.length).toBeGreaterThan(10);
    for (const run of runs) {
      expect(run).not.toContain("${{");
    }
  });

  it("restores nothing from a cache", () => {
    expect(workflow).not.toMatch(/\bcache:|actions\/cache/);
  });
});
