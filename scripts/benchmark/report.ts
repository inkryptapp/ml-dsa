// Turns exported runs into the `## Benchmarks` section of the README.
import {
  NO_PAGE_MEMORY_API,
  FULL_SETTINGS,
  LIBRARIES,
  type Library,
  type Measurement,
  type Metric,
  type Run,
  type Workload,
} from "./model.ts";
import { type Summary, batchStatistics, changedSpeed, summarize } from "./statistics.ts";

export interface PublishedRun {
  /** Path of the exported JSON, relative to the project. */
  readonly file: string;
  readonly run: Run;
}

/** Why the timings of a run must not be published. Failed operations are results, not reasons. */
export function invalidReasons({ metadata: { settings, build }, hiddenDuring }: Run): string[] {
  const reasons: string[] = [];
  if (hiddenDuring.length > 0) {
    reasons.push(`the page was hidden during: ${hiddenDuring.join("; ")}`);
  }
  if (!build.clean) {
    reasons.push("the tree had uncommitted changes, so the revision does not identify the build");
  }
  for (const key of ["startupTrials", "warmupMs", "batches", "batchMs"] as const) {
    if (settings[key] < FULL_SETTINGS[key]) {
      reasons.push(`${key} was ${settings[key]}, below ${FULL_SETTINGS[key]}`);
    }
  }
  return reasons;
}

/** The number of trials, workloads and memory phases with an error or an incorrect result. */
export function countFailures({ startup, warm, memory }: Run): number {
  return (
    startup.filter((trial) => "error" in trial || !trial.correct).length +
    warm.filter(
      (entry) =>
        "error" in entry ||
        entry.warmup.rejected > 0 ||
        entry.batches.some(({ correct }) => !correct),
    ).length +
    memory.filter((sample) => "error" in sample).length
  );
}

// The README also ships in the npm package, which does not contain these files.
const REPOSITORY_FILES = "https://github.com/inkryptapp/ml-dsa/blob/main";

const integer = (value: number) => Math.round(value).toLocaleString("en-US");

/** Three significant digits, or all digits of the integer part. */
const milliseconds = (value: number) => {
  const exponent = value > 0 ? Math.floor(Math.log10(value)) : 0;
  return value.toFixed(Math.max(0, 2 - exponent));
};

const spread = ({ median, p25, p75 }: Summary) =>
  `${milliseconds(median)} ms (${milliseconds(p25)}–${milliseconds(p75)})`;

const metric = (value: Metric, format: (value: number) => string) =>
  typeof value === "number" ? format(value) : `N/A: ${value.unavailable}`;

const mebibytes = (value: number) => `${(value / 2 ** 20).toFixed(2)} MiB`;

const failed = (problem: string) => `**failed**: ${problem}`;

function table(header: readonly string[], rows: readonly (readonly string[])[]): string {
  // Error messages are the only cells with text from outside this file.
  const line = (cells: readonly string[]) =>
    `| ${cells.map((cell) => cell.replaceAll("|", "\\|").replaceAll("\n", " ")).join(" | ")} |`;
  return [line(header), line(header.map(() => "---")), ...rows.map(line)].join("\n");
}

const libraryName = ({ metadata: { packages } }: Run, library: Library) =>
  `${packages[library].name} ${packages[library].version}`;

const browserName = ({ metadata: { browser } }: Run) => `${browser.name} ${browser.version}`;

function measurementCell(measurement: Measurement | undefined): string {
  if (measurement === undefined) {
    return failed("not measured");
  }
  if ("error" in measurement) {
    return failed(measurement.error);
  }
  const { warmup, batches } = measurement;
  if (warmup.rejected > 0) {
    return failed(`${warmup.rejected} verifications rejected in the warm-up`);
  }
  const incorrect = batches.filter(({ correct }) => !correct).length;
  if (incorrect > 0) {
    return failed(`${incorrect} of ${batches.length} batches incorrect`);
  }
  const statistics = batchStatistics(batches);
  const { operationsPerSecond } = statistics;
  const throughput =
    operationsPerSecond < 10 ? operationsPerSecond.toFixed(1) : integer(operationsPerSecond);
  const mark = changedSpeed(warmup, batches) ? " †" : "";
  return `${spread(statistics)}, ${throughput}/s${mark}`;
}

function warmTable(run: Run): string {
  const label = ({ parameterSet, operation, input }: Workload) =>
    `${parameterSet} ${operation}${input === null ? "" : `, ${input}`}`;
  const rows = new Map<string, Partial<Record<Library, Measurement>>>();
  for (const measurement of run.warm) {
    const key = label(measurement.workload);
    rows.set(key, { ...rows.get(key), [measurement.library]: measurement });
  }
  return table(
    ["Workload", ...LIBRARIES.map((library) => libraryName(run, library))],
    [...rows].map(([name, row]) => [
      name,
      ...LIBRARIES.map((library) => measurementCell(row[library])),
    ]),
  );
}

function startupRow(run: Run, library: Library): string[] {
  const row = [browserName(run), libraryName(run, library)];
  const trials = run.startup.filter((trial) => trial.library === library);
  const timed = trials.flatMap((trial) => ("error" in trial ? [] : [trial]));
  const error = trials.find((trial) => "error" in trial);
  if (error !== undefined) {
    return [...row, failed(error.error), "", ""];
  }
  const incorrect = timed.filter(({ correct }) => !correct).length;
  if (incorrect > 0) {
    return [...row, failed(`${incorrect} of ${trials.length} trials incorrect`), "", ""];
  }
  return [
    ...row,
    ...(["importMs", "firstKeygenMs", "totalMs"] as const).map((key) =>
      spread(summarize(timed.map((trial) => trial[key]))),
    ),
  ];
}

/** Whether every library lacks both page metrics because the API is missing, not for any failure. */
function lacksPageMemoryApi({ memory }: Run): boolean {
  const isMissing = (value: Metric) =>
    typeof value !== "number" && value.unavailable === NO_PAGE_MEMORY_API;
  return LIBRARIES.every((library) => {
    const sample = memory.find((entry) => entry.library === library);
    return (
      sample !== undefined &&
      !("error" in sample) &&
      isMissing(sample.pageBeforeInitialization) &&
      isMissing(sample.pageAfterWarmup)
    );
  });
}

/** The memory rows of the browsers that can estimate page memory, and the names of the others. */
function memorySection(runs: readonly Run[]): string {
  const measured = runs.filter((run) => !lacksPageMemoryApi(run));
  const rows = measured.flatMap((run) =>
    LIBRARIES.map((library) => {
      const row = [browserName(run), libraryName(run, library)];
      const sample = run.memory.find((entry) => entry.library === library);
      if (sample === undefined || "error" in sample) {
        return [...row, failed(sample?.error ?? "not measured"), "", ""];
      }
      return [
        ...row,
        metric(sample.pageBeforeInitialization, mebibytes),
        metric(sample.pageAfterWarmup, mebibytes),
        metric(sample.wasmLinearCapacity, mebibytes),
      ];
    }),
  );
  const paragraphs: string[] = [];
  if (rows.length > 0) {
    paragraphs.push(
      "The page columns estimate the whole page with its workers, not the library. They do not show peak use.",
      table(
        [
          "Browser",
          "Library",
          "Page before initialization",
          "Page after warm-up",
          "WebAssembly linear memory",
        ],
        rows,
      ),
    );
  }
  const others = runs.filter(lacksPageMemoryApi).map(browserName);
  if (others.length > 0) {
    const hasFigures = measured.some(({ memory }) =>
      memory.some(
        (sample) =>
          !("error" in sample) &&
          [sample.pageBeforeInitialization, sample.pageAfterWarmup].some(Number.isFinite),
      ),
    );
    const reference = hasFigures ? " For them, the figures above are only a rough reference." : "";
    paragraphs.push(
      `Page memory cannot be measured in ${others.join(" and ")}, because \`measureUserAgentSpecificMemory()\` does not exist there.${reference}`,
    );
  }
  return paragraphs.join("\n\n");
}

/** Renders runs of one build on one host, one for each browser. */
export function renderSection(runs: readonly PublishedRun[]): string {
  const [first] = runs;
  if (first === undefined) {
    throw new Error("no runs to render");
  }
  for (const { file, run } of runs) {
    const reasons = invalidReasons(run);
    if (reasons.length > 0) {
      throw new Error(`${file} cannot be published: ${reasons.join("; ")}`);
    }
    const common = ({ metadata, sizes }: Run) =>
      JSON.stringify([
        metadata.build,
        metadata.packages,
        metadata.bundler,
        metadata.settings,
        metadata.host.hardware,
        metadata.host.memoryBytes,
        metadata.host.os,
        sizes,
      ]);
    if (common(run) !== common(first.run)) {
      throw new Error(`${file} and ${first.file} are not of the same build, host and settings`);
    }
  }

  const { metadata, sizes } = first.run;
  const { host, build, bundler, settings } = metadata;
  const dates = [...new Set(runs.map(({ run }) => run.metadata.startedAt.slice(0, 10)))].sort();
  const rowsOfEach = (row: (run: Run, library: Library) => string[]) =>
    runs.flatMap(({ run }) => LIBRARIES.map((library) => row(run, library)));

  return `## Benchmarks

Measured on ${dates.join(" and ")} on one ${host.hardware} with ${host.memoryBytes / 2 ** 30} GiB of memory and ${host.os}. These figures describe this host, these browser versions and this build. They are not a speed guarantee. [docs/benchmark.md](${REPOSITORY_FILES}/docs/benchmark.md) describes the method, its limits and how to repeat it.

- Build: revision \`${build.revision}\`, npm tarball SHA-256 \`${build.tarballSha256}\`
- Bundles: ${bundler.name} ${bundler.version}, minified, all three parameter sets, the same settings for each library
- Raw data: ${runs.map(({ file, run }) => `[${browserName(run)}](${REPOSITORY_FILES}/${file})`).join(", ")}

The libraries do different work in the same operation:

| Library | Timed key generation | Timed signing | Expands the seed in each signature |
| --- | --- | --- | --- |
| ${libraryName(first.run, "ml-dsa")} | Draws the seed with \`crypto.getRandomValues\` and derives the raw public key | Draws the randomness with \`crypto.getRandomValues\` and signs from the retained seed | **Yes** |
| ${libraryName(first.run, "noble")} | Draws the seed and returns both keys | Uses the expanded secret key and draws the randomness | No |
| ${libraryName(first.run, "mldsa-wasm")} | Draws the seed and resolves to key objects | Uses the prepared private key and draws the randomness | No |

### Size

Bytes. The bundle includes runtime dependencies and the embedded WebAssembly, so do not add the last column to it. The tarball is the package alone: npm also installs \`@noble/curves\` and \`@noble/hashes\` for Noble, which its tarball size excludes.

${table(
  ["Library", "npm tarball", "Minified bundle", "Bundle, gzip", "Raw WebAssembly"],
  LIBRARIES.map((library) => {
    const { tarballBytes, bundleBytes, gzipBytes, wasmBytes } = sizes[library];
    return [
      libraryName(first.run, library),
      integer(tarballBytes),
      integer(bundleBytes),
      integer(gzipBytes),
      metric(wasmBytes, integer),
    ];
  }),
)}

### Startup

Median (p25–p75) of ${settings.startupTrials} trials, each in a new worker that exists before the clock starts. The first key generation uses ${settings.firstParameterSet} and includes WebAssembly initialization. HTTP caching was off, but a browser may reuse compiled code. The smallest clock step seen was ${runs.map(({ run }) => `${milliseconds(run.timerStepMs)} ms in ${browserName(run)}`).join(", ")}.

${table(["Browser", "Library", "Import", "First key generation", "Total"], rowsOfEach(startupRow))}

### Repeated operations

Median (p25–p75) of the average time per operation in each of ${settings.batches} batches, then operations per second from the median. These are batch statistics, not the spread of single operations. mldsa-wasm wipes discarded keys later, in a \`FinalizationRegistry\` callback that runs between the batches, so its times exclude that cleanup. ml-dsa and Noble clear their own working memory before they return. They leave the returned seed or secret key to the caller, and the benchmark does not wipe it.

† The slowest batch took at least twice the time per operation of the fastest batch or of the warm-up. The median may describe only one of two speeds, so do not compare it. The raw data has every batch.

${runs
  .map(
    ({ run }) =>
      `<details>\n<summary>${browserName(run)}</summary>\n\n${warmTable(run)}\n\n</details>`,
  )
  .join("\n\n")}

### Memory

${memorySection(runs.map(({ run }) => run))}
`;
}

const NEW_README = `# ml-dsa

> An independent WebAssembly build of mldsa-native, maintained by inkryptapp. This package is neither published nor endorsed by NIST or pq-code-package.
`;

/** Replaces the benchmark section, or puts it before the license or at the end. */
export function placeSection(readme: string | undefined, section: string): string {
  const text = readme ?? NEW_README;
  const headings = [...text.matchAll(/^## .*$/gm)];
  const current = headings.findIndex(([heading]) => heading === "## Benchmarks");
  const start =
    headings[current]?.index ??
    headings.find(([heading]) => heading === "## License")?.index ??
    text.length;
  const end = current === -1 ? start : (headings[current + 1]?.index ?? text.length);
  const after = text.slice(end);
  return `${text.slice(0, start).trimEnd()}\n\n${section.trimEnd()}\n${after && `\n${after}`}`;
}
