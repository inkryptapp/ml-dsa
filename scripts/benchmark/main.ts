// Measures the public API of ml-dsa and two other libraries in a desktop browser.
// docs/benchmark.md describes the method.
//
//   run <application>     full run; writes docs/benchmarks/<date>-<browser>.json
//   smoke <application>   the same with tiny durations; writes .tmp/benchmark/smoke-<browser>.json
//   render <json>...      writes the runs into the README as its `## Benchmarks` section
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { findBrowser } from "./browsers.ts";
import { packLibraries } from "./bundle.ts";
import { FULL_SETTINGS, type Run, type Settings } from "./model.ts";
import { countFailures, invalidReasons, placeSection, renderSection } from "./report.ts";
import { runBenchmark } from "./run.ts";

const root = join(import.meta.dirname, "..", "..");
const work = join(root, ".tmp", "benchmark");

const SMOKE_SETTINGS: Settings = {
  ...FULL_SETTINGS,
  startupTrials: 2,
  warmupMs: 5,
  batches: 2,
  batchMs: 5,
};

const format = (file: string) =>
  execFileSync(join(root, "node_modules", ".bin", "oxfmt"), [file], { cwd: root });

async function measure(application: string, settings: Settings, full: boolean): Promise<void> {
  const browser = findBrowser(application, join(work, "profile"));
  const name = browser.name.toLowerCase();
  const date = new Date().toISOString().slice(0, 10);
  const published = join(root, "docs", "benchmarks", `${date}-${name}.json`);
  if (full && existsSync(published)) {
    throw new Error(`${relative(root, published)} exists, and the README may link to it`);
  }
  if (process.platform === "darwin") {
    // Keeps the display on, because the page is hidden once it sleeps. Ends with this process.
    spawn("caffeinate", ["-di", "-w", String(process.pid)], { stdio: "ignore" }).unref();
  }
  const run = await runBenchmark({
    directory: join(work, "bundles"),
    tarballs: packLibraries(join(work, "tarballs")),
    settings,
    browser,
    log: (line) => console.log(line),
  });

  const reasons = invalidReasons(run);
  const file =
    full && reasons.length === 0
      ? published
      : join(work, `${full ? "invalid" : "smoke"}-${name}.json`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(run));
  format(file);
  console.log(`wrote ${relative(root, file)}`);

  const failures = countFailures(run);
  if (failures > 0) {
    console.error(`${failures} measurements failed or gave incorrect results`);
    process.exitCode = 1;
  }
  for (const reason of reasons) {
    console.error(`not publishable: ${reason}`);
    process.exitCode = full ? 1 : process.exitCode;
  }
}

function render(files: readonly string[]): void {
  const section = renderSection(
    files.map((file) => {
      const run: Run = JSON.parse(readFileSync(file, "utf8"));
      return { file: relative(root, resolve(file)), run };
    }),
  );
  const readme = join(root, "README.md");
  writeFileSync(
    readme,
    placeSection(existsSync(readme) ? readFileSync(readme, "utf8") : undefined, section),
  );
  format(readme);
  console.log("wrote README.md");
}

const [mode, ...paths] = process.argv.slice(2);
const [path] = paths;
if (mode === "run" && path !== undefined) {
  await measure(path, FULL_SETTINGS, true);
} else if (mode === "smoke" && path !== undefined) {
  await measure(path, SMOKE_SETTINGS, false);
} else if (mode === "render" && path !== undefined) {
  render(paths);
} else {
  console.error("usage: pnpm run benchmark run|smoke <application path> | render <json file>...");
  process.exitCode = 2;
}
