import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { Run } from "../../scripts/benchmark/model.ts";
import { SETTINGS, packedTarball, runDirectory, runInNode } from "./fixtures.ts";

let work: string;

beforeAll(() => {
  work = runDirectory();
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** Packs ml-dsa with faults around the real operations, each in another parameter set. */
function packFaultyTarball(): string {
  const faulty = join(work, "faulty");
  mkdirSync(faulty);
  execFileSync("tar", ["-xzf", packedTarball(), "-C", faulty]);
  const dist = join(faulty, "package", "dist");
  renameSync(join(dist, "index.js"), join(dist, "real.js"));
  writeFileSync(
    join(dist, "index.js"),
    `import * as real from "./real.js";
let verifications = 0;
const isBenchmarkSeed = (seed) => seed.every((byte, index) => byte === index);
export const mlDsa44 = {
  ...real.mlDsa44,
  // The first call checks an altered signature. The second one is in the warm-up.
  verify: (options) =>
    real.mlDsa44.verify(options) ? (++verifications === 1 ? "yes" : true) : false,
};
export const mlDsa65 = {
  ...real.mlDsa65,
  keygen: (seed) => {
    if (isBenchmarkSeed(seed)) {
      throw new Error("no import");
    }
    return real.mlDsa65.keygen(seed);
  },
};
export const mlDsa87 = {
  ...real.mlDsa87,
  keygen: (seed) => real.mlDsa87.keygen(seed).slice(isBenchmarkSeed(seed) ? 0 : 1),
  sign: (options) => {
    const signature = real.mlDsa87.sign(options);
    signature[0] ^= options.message.length === 1_048_575 ? 1 : 0;
    return signature;
  },
};
`,
  );
  const tarball = join(work, "faulty.tgz");
  execFileSync("tar", ["-czf", tarball, "-C", faulty, "package"]);
  return tarball;
}

describe("a run with a faulty library", { timeout: 120_000 }, () => {
  let run: Run;
  beforeAll(async () => {
    const settings = { ...SETTINGS, startupTrials: 1, warmupMs: 1, batches: 1, batchMs: 1 };
    run = await runInNode(work, "faulty-run", packFaultyTarball(), settings);
  }, 120_000);

  test("flags a startup trial whose key is malformed and keeps the others", () => {
    expect(run.startup).toEqual([
      { library: "ml-dsa", error: expect.stringContaining("publicKey") },
      expect.objectContaining({ library: "noble", correct: true }),
      expect.objectContaining({ library: "mldsa-wasm", correct: true }),
    ]);
  });

  test("counts a verification in the warm-up that returned anything but true", () => {
    const entry = run.warm.find(
      ({ library, workload }) =>
        library === "ml-dsa" &&
        workload.parameterSet === "ML-DSA-44" &&
        workload.operation === "verify",
    );
    expect(entry).toMatchObject({ warmup: { rejected: 1 }, batches: [{ correct: true }] });
  });

  test("measures key generation when only the import of the fixed seed fails", () => {
    const results = run.warm.filter(
      ({ library, workload }) => library === "ml-dsa" && workload.parameterSet === "ML-DSA-65",
    );
    expect(results.map((entry) => [entry.workload.operation, "error" in entry])).toEqual([
      ["keygen", false],
      ...Array.from({ length: 5 }, () => ["sign", true]),
      ...Array.from({ length: 5 }, () => ["verify", true]),
    ]);
  });

  test("records a memory phase with an incorrect signature as an error", () => {
    expect(run.memory).toEqual([
      { library: "ml-dsa", error: "Error: the warm-up gave an incorrect signature" },
      expect.objectContaining({ library: "noble", wasmLinearCapacity: expect.any(Object) }),
      expect.objectContaining({
        library: "mldsa-wasm",
        wasmLinearCapacity: expect.any(Number),
      }),
    ]);
  });
});
