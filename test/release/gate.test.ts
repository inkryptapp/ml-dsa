import { rmSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { BROWSERS, type Fixture, TESTS, createFixture, editEvidence } from "./harness.ts";

/** Runs the gate as the `Required checks` job does, on evidence that by default passes. */
function gate(fixture: Fixture, env: Record<string, string> = {}) {
  Object.assign(fixture.env, { CHECKS_RESULT: "success", TARBALL_SHA256: fixture.sha256, ...env });
  return fixture.run("gate.ts", [fixture.evidenceDir]);
}

function expectBlocked(result: ReturnType<typeof gate>, reason: RegExp): void {
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(reason);
}

// The fixture's fake npm is a Unix shebang script; the checks run on Ubuntu.
describe.skipIf(process.platform === "win32")("the merge gate", () => {
  it("passes when every check passed on the packed tarball", () => {
    const fixture = createFixture();

    const result = gate(fixture);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(fixture.sha256);
  });

  // `needs.<job>.result` of a job that failed, was skipped or cancelled, or that nothing names.
  it.each(["failure", "skipped", "cancelled", ""])("blocks the result %j", (result) => {
    expectBlocked(gate(createFixture(), { CHECKS_RESULT: result }), /must end with success/);
  });

  it.each(["quality", "wasm", "test-node-22", "test-node-lts"])(
    "blocks when the %s job left no evidence, although the workflow succeeded",
    (check) => {
      const fixture = createFixture();
      rmSync(join(fixture.evidenceDir, `${check}.json`));

      expectBlocked(gate(fixture), new RegExp(`Missing evidence from the ${check} check`));
    },
  );

  it.each(["wasm", "test-node-22", "test-node-lts"])(
    "blocks when the %s job tested another tarball",
    (check) => {
      const fixture = createFixture();
      editEvidence(fixture, check, { tarballSha256: "f".repeat(64) });

      expectBlocked(gate(fixture), new RegExp(`${check} check tested the tarball .* f{64}, not`));
    },
  );

  it("blocks when the pack job reported no digest", () => {
    const fixture = createFixture();
    for (const check of ["wasm", "test-node-22", "test-node-lts"]) {
      editEvidence(fixture, check, { tarballSha256: "" });
    }

    expectBlocked(gate(fixture, { TARBALL_SHA256: "" }), /no SHA-256 of the packed tarball/);
  });

  it.each([
    ["test-node-22", { node: "v26.4.0" }, /test-node-22 check ran on Node.js v26.4.0, not 22/],
    ["test-node-22", { node: "v220.0.0" }, /ran on Node.js v220.0.0, not 22/],
    ["test-node-lts", { node: "v24.11.0" }, /ran on Node.js v24.11.0, not 26 or later/],
    ["test-node-lts", { browsers: { ...BROWSERS, firefox: "" } }, /did not record a firefox/],
    ["test-node-lts", { tests: undefined }, /did not pass the vectors of spec #21/],
    [
      "test-node-lts",
      { tests: { ...TESTS, passed: 1938 } },
      /recorded 1938 passed tests, fewer than 2023/,
    ],
    [
      "test-node-lts",
      {
        tests: {
          ...TESTS,
          passed: 2016,
          skipped: Array(7).fill("test/browser/browsers.test.ts: a"),
        },
      },
      /recorded 2016 passed tests, fewer than 2023/,
    ],
    ["test-node-lts", { tests: { ...TESTS, passed: 2000.5 } }, /did not record its passed and/],
    [
      "test-node-lts",
      { tests: { ...TESTS, skipped: ["test/interop/node.test.ts: ML-DSA-44: native"] } },
      /test-node-lts check skipped test\/interop\/node.test.ts: ML-DSA-44: native/,
    ],
  ])("blocks incomplete evidence from %s: %o", (check, change, reason) => {
    const fixture = createFixture();
    editEvidence(fixture, check, change);

    expectBlocked(gate(fixture), reason);
  });

  it("accepts a later LTS line", () => {
    const fixture = createFixture();
    editEvidence(fixture, "test-node-lts", { node: "v28.11.0" });

    const result = gate(fixture);

    expect(result.status, result.stderr).toBe(0);
  });

  it("accepts the documented native WebCrypto skips on Node.js 22", () => {
    const fixture = createFixture();
    const skipped = ["test/interop/node.test.ts: ML-DSA-44: native signs, package verifies"];
    editEvidence(fixture, "test-node-22", { tests: { ...TESTS, skipped } });

    const result = gate(fixture);

    expect(result.status, result.stderr).toBe(0);
  });
});
