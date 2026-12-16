import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname, tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { LIBRARIES, type Run, type Settings } from "../../scripts/benchmark/model.ts";
import { runBenchmark } from "../../scripts/benchmark/run.ts";
import { packedTarball } from "./fixtures.ts";

const root = join(import.meta.dirname, "..", "..");
const SETTINGS: Settings = {
  startupTrials: 2,
  firstParameterSet: "ML-DSA-87",
  warmupMs: 6,
  batches: 2,
  batchMs: 2,
};

let work: string;

beforeAll(() => {
  mkdirSync(join(root, ".tmp"), { recursive: true });
  work = mkdtempSync(join(root, ".tmp", "benchmark-run-"));
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

async function runInNode(name: string, tarball: string, settings: Settings): Promise<Run> {
  const stand = join(work, "registry.tgz");
  writeFileSync(stand, "12345");
  return runBenchmark({
    directory: join(work, name),
    tarballs: { "ml-dsa": tarball, noble: stand, "mldsa-wasm": stand },
    settings,
    browser: {
      name: "Node.js",
      version: process.versions.node,
      launchArguments: [],
      open: (url) => {
        const child = spawn(
          process.execPath,
          [join(import.meta.dirname, "browser.ts"), url, join(work, `${name}-browser`)],
          {
            stdio: "inherit",
          },
        );
        return async () => void child.kill();
      },
    },
    log: () => {},
  });
}

describe("a run with tiny durations", { timeout: 120_000 }, () => {
  let run: Run;
  beforeAll(async () => {
    run = await runInNode("sound", packedTarball(), SETTINGS);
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
      "ml-dsa": { name: "ml-dsa", version: "0.0.0" },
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
    run = await runInNode("faulty-run", packFaultyTarball(), settings);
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
