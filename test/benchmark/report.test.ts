import { describe, expect, test } from "vitest";

import {
  FULL_SETTINGS,
  LIBRARIES,
  type Metric,
  type Measurement,
  NO_PAGE_MEMORY_API,
  type Run,
} from "../../scripts/benchmark/model.ts";
import {
  countFailures,
  invalidReasons,
  placeSection,
  renderSection,
} from "../../scripts/benchmark/report.ts";

const keygen = { parameterSet: "ML-DSA-44", operation: "keygen", input: null } as const;
const rfc = { parameterSet: "ML-DSA-87", operation: "sign", input: "RFC 10073" } as const;
const verify = { parameterSet: "ML-DSA-44", operation: "verify", input: "32 bytes" } as const;
const batch = (operations: number, elapsedMs: number, correct = true) => ({
  operations,
  elapsedMs,
  correct,
});
const warmup = { operations: 1, elapsedMs: 1000, rejected: 0 };
const warm: readonly Measurement[] = [
  // Batch averages 0.1, 0.2 and 0.4 ms.
  {
    library: "ml-dsa",
    workload: keygen,
    warmup,
    batches: [batch(1000, 100), batch(500, 100), batch(250, 100)],
  },
  // Batch averages 12 and 14 ms.
  { library: "noble", workload: keygen, warmup, batches: [batch(10, 120), batch(10, 140)] },
  {
    library: "mldsa-wasm",
    workload: keygen,
    warmup,
    batches: [batch(10, 100), batch(10, 100, false)],
  },
  { library: "noble", workload: rfc, error: "RangeError: no memory" },
  // Batch average 250 ms, after a warm-up at 100 ms.
  {
    library: "mldsa-wasm",
    workload: rfc,
    warmup: { operations: 10, elapsedMs: 1000, rejected: 0 },
    batches: [batch(1, 250)],
  },
  { library: "ml-dsa", workload: rfc, warmup, batches: [batch(50, 100)] },
  // Batch averages 0.0552 and 0.0556 ms.
  {
    library: "ml-dsa",
    workload: verify,
    warmup,
    batches: [batch(1000, 55.2), batch(1000, 55.6)],
  },
  // Batch average 0.00123 ms.
  { library: "noble", workload: verify, warmup, batches: [batch(100_000, 123)] },
  {
    library: "mldsa-wasm",
    workload: verify,
    warmup: { ...warmup, rejected: 2 },
    batches: [batch(10, 100)],
  },
];

const run: Run = {
  schema: 1,
  metadata: {
    startedAt: "2026-01-02T03:04:05.000Z",
    finishedAt: "2026-01-02T03:14:05.000Z",
    host: {
      hardware: "Example CPU",
      memoryBytes: 17_179_869_184,
      os: "macOS 1.2 (3A4)",
      nodeVersion: "22.0.0",
      loadPerCore: 0.25,
      power: "AC Power",
    },
    browser: { name: "Example", version: "9.8", userAgent: "Example/9.8", launchArguments: [] },
    build: { revision: "a".repeat(40), clean: true, tarballSha256: "b".repeat(64) },
    packages: {
      "ml-dsa": { name: "ml-dsa", version: "0.0.0" },
      noble: { name: "@noble/post-quantum", version: "0.8.0" },
      "mldsa-wasm": { name: "mldsa-wasm", version: "0.0.4" },
    },
    bundler: { name: "rolldown", version: "1.4.0", options: {} },
    compression: { format: "gzip", options: {} },
    responseHeaders: { "cache-control": "no-store" },
    settings: FULL_SETTINGS,
    inputs: [],
  },
  sizes: {
    "ml-dsa": { tarballBytes: 1000, bundleBytes: 2000, gzipBytes: 1500, wasmBytes: 1234 },
    noble: {
      tarballBytes: 1_234_567,
      bundleBytes: 20,
      gzipBytes: 15,
      wasmBytes: { unavailable: "no module" },
    },
    "mldsa-wasm": { tarballBytes: 1, bundleBytes: 2, gzipBytes: 3, wasmBytes: 4 },
  },
  crossOriginIsolated: true,
  timerStepMs: 0.005,
  hiddenDuring: [],
  startup: [
    { library: "ml-dsa", importMs: 1, firstKeygenMs: 2, totalMs: 3, correct: true },
    { library: "ml-dsa", importMs: 3, firstKeygenMs: 4, totalMs: 7, correct: true },
    { library: "noble", importMs: 1, firstKeygenMs: 2, totalMs: 3, correct: false },
    { library: "mldsa-wasm", error: "Error: blocked" },
  ],
  warm,
  memory: [
    {
      library: "ml-dsa",
      pageBeforeInitialization: 1_048_576,
      pageAfterWarmup: 3_145_728,
      wasmLinearCapacity: 1_376_256,
    },
    {
      library: "noble",
      pageBeforeInitialization: { unavailable: "no API" },
      pageAfterWarmup: { unavailable: "no API" },
      wasmLinearCapacity: { unavailable: "no module" },
    },
    { library: "mldsa-wasm", error: "Error: no memory" },
  ],
};
const file = "docs/benchmarks/example.json";
const withMetadata = (metadata: Partial<Run["metadata"]>): Run => ({
  ...run,
  metadata: { ...run.metadata, ...metadata },
});

describe("the rendered section", () => {
  const section = renderSection([{ file, run }]);

  // † marks a speed that changed by half or more, within the batches or since the warm-up.
  test("gives the median, quartiles and throughput of the batch averages", () => {
    expect(section).toContain(
      "| ML-DSA-44 keygen | 0.200 ms (0.150–0.300), 5,000/s † | 13.0 ms (12.5–13.5), 77/s | **failed**: 1 of 2 batches incorrect |",
    );
    expect(section).toContain(
      "| ML-DSA-87 sign, RFC 10073 | 2.00 ms (2.00–2.00), 500/s | **failed**: RangeError: no memory | 250 ms (250–250), 4.0/s † |",
    );
  });

  test("keeps three significant digits below 0.1 ms and flags a rejection in the warm-up", () => {
    expect(section).toContain(
      "| ML-DSA-44 verify, 32 bytes | 0.0554 ms (0.0553–0.0555), 18,051/s | 0.00123 ms (0.00123–0.00123), 813,008/s | **failed**: 2 verifications rejected in the warm-up |",
    );
  });

  test("says which work and which packages the figures leave out", () => {
    expect(section).toContain("`@noble/curves` and `@noble/hashes`");
    expect(section).toContain("FinalizationRegistry");
  });

  test("keeps startup separate, with failures flagged", () => {
    expect(section).toContain(
      "| Example 9.8 | ml-dsa 0.0.0 | 2.00 ms (1.50–2.50) | 3.00 ms (2.50–3.50) | 5.00 ms (4.00–6.00) |",
    );
    expect(section).toContain(
      "| Example 9.8 | @noble/post-quantum 0.8.0 | **failed**: 1 of 1 trials incorrect |",
    );
    expect(section).toContain("| Example 9.8 | mldsa-wasm 0.0.4 | **failed**: Error: blocked |");
  });

  test("gives sizes and memory, with the reason for each missing metric", () => {
    expect(section).toContain("| ml-dsa 0.0.0 | 1,000 | 2,000 | 1,500 | 1,234 |");
    expect(section).toContain(
      "| @noble/post-quantum 0.8.0 | 1,234,567 | 20 | 15 | N/A: no module |",
    );
    expect(section).toContain("| Example 9.8 | ml-dsa 0.0.0 | 1.00 MiB | 3.00 MiB | 1.31 MiB |");
    expect(section).toContain(
      "| Example 9.8 | @noble/post-quantum 0.8.0 | N/A: no API | N/A: no API | N/A: no module |",
    );
    expect(section).toContain("| Example 9.8 | mldsa-wasm 0.0.4 | **failed**: Error: no memory |");
  });

  describe("with a browser that cannot estimate page memory", () => {
    const missing = { unavailable: NO_PAGE_MEMORY_API };
    const otherWith = (page: {
      pageBeforeInitialization: Metric;
      pageAfterWarmup: Metric;
    }): Run => ({
      ...withMetadata({ browser: { ...run.metadata.browser, name: "Other" } }),
      memory: LIBRARIES.map((library) => ({ library, ...page, wasmLinearCapacity: 1_376_256 })),
    });
    const other = otherWith({ pageBeforeInitialization: missing, pageAfterWarmup: missing });
    const memoryOf = (...runs: Run[]) =>
      renderSection(runs.map((entry) => ({ file, run: entry }))).split("### Memory")[1];

    test("names it below the figures of the others", () => {
      const memory = memoryOf(run, other);
      expect(memory).toContain("| Example 9.8 | ml-dsa 0.0.0 |");
      expect(memory).not.toContain("| Other 9.8 |");
      expect(memory).toContain("Page memory cannot be measured in Other 9.8,");
      expect(memory).toContain("only a rough reference");
      expect(section).not.toContain("cannot be measured");
    });

    test("shows no table and refers to no figures if no browser can", () => {
      const memory = memoryOf(other);
      expect(memory).toContain("Page memory cannot be measured in Other 9.8,");
      expect(memory).not.toContain("|");
      expect(memory).not.toContain("rough reference");
    });

    test("refers to no figures if every measurement of the others failed", () => {
      const failing: Run = {
        ...run,
        memory: LIBRARIES.map((library) => ({ library, error: "Error: no memory" })),
      };
      const memory = memoryOf(failing, other);
      expect(memory).toContain("| Example 9.8 | ml-dsa 0.0.0 | **failed**: Error: no memory |");
      expect(memory).toContain("Page memory cannot be measured in Other 9.8,");
      expect(memory).not.toContain("rough reference");
    });

    test("keeps a browser in the table if a library was not measured", () => {
      const memory = memoryOf({ ...other, memory: other.memory.slice(1) });
      expect(memory).toContain("| Other 9.8 | ml-dsa 0.0.0 | **failed**: not measured |");
      expect(memory).not.toContain("cannot be measured");
    });

    test("keeps a browser in the table if its measurement failed", () => {
      const thrown = { unavailable: "SecurityError: not isolated" };
      const memory = memoryOf(
        otherWith({ pageBeforeInitialization: thrown, pageAfterWarmup: 1_048_576 }),
      );
      expect(memory).toContain(
        "| Other 9.8 | ml-dsa 0.0.0 | N/A: SecurityError: not isolated | 1.00 MiB | 1.31 MiB |",
      );
      expect(memory).not.toContain("cannot be measured");
    });
  });

  test("identifies the date, build, host, raw data and method", () => {
    for (const fact of [
      "2026-01-02",
      "a".repeat(40),
      "b".repeat(64),
      "Example CPU",
      "macOS 1.2 (3A4)",
      "(https://github.com/inkryptapp/ml-dsa/blob/main/docs/benchmarks/example.json)",
      "(https://github.com/inkryptapp/ml-dsa/blob/main/docs/benchmark.md)",
    ]) {
      expect(section).toContain(fact);
    }
  });

  test("refuses runs of different builds or hosts", () => {
    for (const other of [
      withMetadata({ build: { ...run.metadata.build, tarballSha256: "c".repeat(64) } }),
      withMetadata({ host: { ...run.metadata.host, memoryBytes: 2 ** 35 } }),
    ]) {
      expect(() =>
        renderSection([
          { file, run },
          { file, run: other },
        ]),
      ).toThrow(/same/);
    }
  });
});

test("counts every failed or incorrect trial, workload and memory phase", () => {
  // Two startup trials, three workloads and one memory phase.
  expect(countFailures(run)).toBe(6);
});

test("a run cannot be published when it was hidden, dirty or shorter than the contract", () => {
  expect(invalidReasons(run)).toEqual([]);
  expect(invalidReasons({ ...run, hiddenDuring: ["memory of noble"] })).toEqual([
    "the page was hidden during: memory of noble",
  ]);
  expect(
    invalidReasons(withMetadata({ build: { ...run.metadata.build, clean: false } })),
  ).toHaveLength(1);
  for (const key of ["startupTrials", "warmupMs", "batches", "batchMs"] as const) {
    const settings = { ...FULL_SETTINGS, [key]: FULL_SETTINGS[key] - 1 };
    expect(invalidReasons(withMetadata({ settings })), key).toHaveLength(1);
  }
  expect(() =>
    renderSection([{ file, run: { ...run, hiddenDuring: ["memory of noble"] } }]),
  ).toThrow(/hidden/);
});

describe("the section in the README", () => {
  const notice =
    "> An independent WebAssembly build of mldsa-native, maintained by inkryptapp. This package is neither published nor endorsed by NIST or pq-code-package.";

  test("starts a missing README with the title and the notice", () => {
    expect(placeSection(undefined, "## Benchmarks\n\nnew\n")).toBe(
      `# ml-dsa\n\n${notice}\n\n## Benchmarks\n\nnew\n`,
    );
  });

  test("goes directly before the license", () => {
    expect(placeSection("# a\n\n## Use\n\nx\n\n## License\n\ny\n", "## Benchmarks\n\nnew\n")).toBe(
      "# a\n\n## Use\n\nx\n\n## Benchmarks\n\nnew\n\n## License\n\ny\n",
    );
  });

  test("replaces an older section, including its subsections", () => {
    const readme = "# a\n\n## Benchmarks\n\nold\n\n### Size\n\nold\n\n## License\n\ny\n";
    expect(placeSection(readme, "## Benchmarks\n\nnew\n")).toBe(
      "# a\n\n## Benchmarks\n\nnew\n\n## License\n\ny\n",
    );
    expect(placeSection("# a\n\n## Benchmarks\n\nold\n", "## Benchmarks\n\nnew\n")).toBe(
      "# a\n\n## Benchmarks\n\nnew\n",
    );
  });
});
