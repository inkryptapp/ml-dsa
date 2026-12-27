import { createHash } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { homedir, hostname, tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, inject, test } from "vitest";

import { LIBRARIES, type Run } from "../../scripts/benchmark/model.ts";
import { SETTINGS, packedTarball, runDirectory, runInNode } from "./fixtures.ts";

const root = join(import.meta.dirname, "..", "..");
// The version of the tarball under test, which may be a release that ML_DSA_TARBALL names.
const { version }: { version?: unknown } = JSON.parse(
  readFileSync(join(inject("consumerDir"), "node_modules", "ml-dsa", "package.json"), "utf8"),
);
let work: string;

beforeAll(() => {
  work = runDirectory();
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("a run with tiny durations", { timeout: 120_000 }, () => {
  let run: Run;
  beforeAll(async () => {
    run = await runInNode(work, "sound", packedTarball(), SETTINGS);
  }, 120_000);

  test("times the required workloads in a rotated library order", () => {
    const inputs = ["32", "130", "1,024", "65,536", "1,048,575"].map((bytes) => `${bytes} bytes`);
    const expected = ["ML-DSA-44", "ML-DSA-65", "ML-DSA-87"].flatMap((parameterSet) => [
      { parameterSet, operation: "keygen", input: null },
      ...["sign", "verify"].flatMap((operation) =>
        inputs.map((input) => ({ parameterSet, operation, input })),
      ),
    ]);
    for (const operation of ["sign", "verify"]) {
      expected.push({ parameterSet: "ML-DSA-87", operation, input: "RFC 10073" });
    }

    expect(run.warm).toHaveLength(expected.length * 3);
    expected.forEach((workload, index) => {
      const group = run.warm.slice(index * 3, index * 3 + 3);
      expect(group.map((entry) => entry.workload)).toEqual([workload, workload, workload]);
      expect(group.map((entry) => entry.library)).toEqual(
        [0, 1, 2].map((offset) => LIBRARIES[(index + offset) % 3]),
      );
    });
    expect(run.metadata.inputs).toEqual([
      { name: "32 bytes", messageBytes: 32, contextBytes: 0 },
      { name: "130 bytes", messageBytes: 130, contextBytes: 0 },
      { name: "1,024 bytes", messageBytes: 1024, contextBytes: 0 },
      { name: "65,536 bytes", messageBytes: 65_536, contextBytes: 0 },
      { name: "1,048,575 bytes", messageBytes: 1_048_575, contextBytes: 0 },
      { name: "RFC 10073", messageBytes: 130, contextBytes: 33 },
    ]);
  });

  test("warms up, then records every batch with its count, time and correctness", () => {
    for (const entry of run.warm) {
      if ("error" in entry) {
        throw new Error(`${entry.library} ${JSON.stringify(entry.workload)}: ${entry.error}`);
      }
      expect(entry.warmup.elapsedMs).toBeGreaterThanOrEqual(6);
      expect(entry.warmup.rejected).toBe(0);
      expect(entry.batches).toHaveLength(2);
      for (const batch of entry.batches) {
        expect(batch.elapsedMs).toBeGreaterThanOrEqual(2);
        expect(batch.operations).toBeGreaterThanOrEqual(1);
        expect(batch.correct).toBe(true);
      }
    }
  });

  test("records startup trials in a rotated order, with a total of both parts", () => {
    expect(run.startup.map(({ library }) => library)).toEqual([
      "ml-dsa",
      "noble",
      "mldsa-wasm",
      "noble",
      "mldsa-wasm",
      "ml-dsa",
    ]);
    for (const trial of run.startup) {
      if ("error" in trial) {
        throw new Error(trial.error);
      }
      expect(trial.importMs).toBeGreaterThan(0);
      expect(trial.firstKeygenMs).toBeGreaterThan(0);
      expect(trial.totalMs).toBeCloseTo(trial.importMs + trial.firstKeygenMs, 6);
      expect(trial.correct).toBe(true);
    }
  });

  test("reports memory that the host shows and the reason for what it does not", () => {
    const page = { unavailable: "the browser has no measureUserAgentSpecificMemory()" };
    const samples = new Map(run.memory.map(({ library, ...sample }) => [library, sample]));
    const mldsaWasm = samples.get("mldsa-wasm");

    expect(samples.get("ml-dsa")).toEqual({
      pageBeforeInitialization: page,
      pageAfterWarmup: page,
      wasmLinearCapacity: 21 * 65_536,
    });
    expect(samples.get("noble")).toEqual({
      pageBeforeInitialization: page,
      pageAfterWarmup: page,
      wasmLinearCapacity: { unavailable: "the library is JavaScript without WebAssembly" },
    });
    expect(mldsaWasm).toMatchObject({ wasmLinearCapacity: expect.any(Number) });
  });

  test("records what ran when the page was hidden", () => {
    expect(run.hiddenDuring).toEqual(["startup trial 1 of 6: ml-dsa"]);
  });

  test("records what was measured, without personal data", () => {
    expect(run.metadata.build.tarballSha256).toBe(
      createHash("sha256").update(readFileSync(packedTarball())).digest("hex"),
    );
    expect(run.metadata.build.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(run.metadata.packages).toEqual({
      "ml-dsa": { name: "ml-dsa", version },
      noble: { name: "@noble/post-quantum", version: "0.8.0" },
      "mldsa-wasm": { name: "mldsa-wasm", version: "0.0.4" },
    });
    expect(run.metadata.settings).toEqual(SETTINGS);

    const exported = JSON.stringify(run);
    for (const personal of [homedir(), tmpdir(), root, hostname()]) {
      expect(exported).not.toContain(personal);
    }
  });
});
