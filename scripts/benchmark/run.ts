import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { cpus, loadavg, platform, release, totalmem, type } from "node:os";
import { join } from "node:path";

import {
  BUNDLER_OPTIONS,
  GZIP_OPTIONS,
  REGISTRY_PACKAGES,
  buildSite,
  installedManifest,
  measureSizes,
} from "./bundle.ts";
import type { Library, Metadata, Run, Settings } from "./model.ts";
import { createPlan } from "./plan.ts";
import { type Open, RESPONSE_HEADERS, collectResult } from "./server.ts";

const root = join(import.meta.dirname, "..", "..");
const command = (file: string, ...args: string[]) =>
  execFileSync(file, args, { cwd: root, encoding: "utf8" }).trim();

/** Never reads the host name, the user or a serial number, because the JSON is published. */
function describeHost(): Metadata["host"] {
  const mac = platform() === "darwin";
  return {
    hardware: cpus()[0]?.model ?? "unknown",
    memoryBytes: totalmem(),
    os: mac
      ? `macOS ${command("sw_vers", "-productVersion")} (${command("sw_vers", "-buildVersion")})`
      : `${type()} ${release()}`,
    nodeVersion: process.versions.node,
    loadPerCore: (loadavg()[0] ?? 0) / cpus().length,
    // The first line names the source. Later lines identify the battery.
    power: mac
      ? (/'(.*)'/.exec(command("pmset", "-g", "batt"))?.[1] ?? "unknown")
      : "not recorded on this system",
  };
}

export interface Browser extends Omit<Metadata["browser"], "userAgent"> {
  readonly open: Open;
}

export interface RunOptions {
  /** An empty or missing directory inside the project, for the bundles. */
  readonly directory: string;
  readonly tarballs: Readonly<Record<Library, string>>;
  readonly settings: Settings;
  readonly browser: Browser;
  readonly log: (line: string) => void;
}

/** Bundles the libraries, runs every workload in the browser and returns the data to export. */
export async function runBenchmark({
  directory,
  tarballs,
  settings,
  browser: { open, ...browser },
  log,
}: RunOptions): Promise<Run> {
  const build = {
    revision: command("git", "rev-parse", "HEAD"),
    clean:
      command(
        "git",
        "status",
        "--porcelain",
        "--untracked-files=normal",
        "--",
        ".",
        ":!docs/benchmarks",
      ) === "",
    tarballSha256: createHash("sha256").update(readFileSync(tarballs["ml-dsa"])).digest("hex"),
  };
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  const site = await buildSite(tarballs["ml-dsa"], directory);
  const sizes = await measureSizes(site, tarballs);
  const { plan, inputs } = createPlan(settings);
  const host = describeHost();

  const startedAt = new Date().toISOString();
  const { userAgent, ...result } = await collectResult(site.directory, plan, open, log);
  const finishedAt = new Date().toISOString();

  const modules = join(root, "node_modules");
  return {
    schema: 1,
    metadata: {
      startedAt,
      finishedAt,
      host,
      browser: { ...browser, userAgent },
      build,
      packages: {
        "ml-dsa": installedManifest(join(directory, "node_modules", "ml-dsa")),
        noble: installedManifest(join(modules, REGISTRY_PACKAGES.noble)),
        "mldsa-wasm": installedManifest(join(modules, REGISTRY_PACKAGES["mldsa-wasm"])),
      },
      bundler: { ...installedManifest(join(modules, "rolldown")), options: BUNDLER_OPTIONS },
      compression: { format: "gzip", options: GZIP_OPTIONS },
      responseHeaders: RESPONSE_HEADERS,
      settings,
      inputs: Object.entries(inputs).map(([name, { message, context }]) => ({
        name,
        messageBytes: message.length,
        contextBytes: context.length,
      })),
    },
    sizes,
    ...result,
  };
}
