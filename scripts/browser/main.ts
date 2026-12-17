// Runs the browser procedure in a real browser and writes its evidence. docs/browser-testing.md
// describes when and how.
//
//   main.ts <application> [--tarball <file>] [--out <directory>]
//       opens the page in Google Chrome, Chrome for Testing, Firefox or Safari on macOS
//   main.ts --serve <label> [--tarball <file>] [--out <directory>]
//       prints the URL to open in any other browser, such as Safari in the iOS Simulator
//
// Without --tarball it builds and packs the working tree. It writes
// <out>/<UTC start time>-<label>.json, by default to .tmp/browser/, and exits with 1 on any problem.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { release, tmpdir, type } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

import type { Open } from "../benchmark/server.ts";
import { openBrowser } from "./browsers.ts";
import { describeProblems, summarize } from "./report.ts";
import { collectReports } from "./server.ts";

const root = join(import.meta.dirname, "..", "..");
const command = (file: string, ...args: string[]) =>
  execFileSync(file, args, { cwd: root, encoding: "utf8" }).trim();

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    serve: { type: "string" },
    tarball: { type: "string" },
    out: { type: "string", default: join(root, ".tmp", "browser") },
  },
});
const [application, ...extra] = positionals;
if ((application === undefined) === (values.serve === undefined) || extra.length > 0) {
  console.error(
    "usage: node scripts/browser/main.ts <application> | --serve <label> [--tarball <file>] [--out <directory>]",
  );
  process.exit(2);
}
const out = resolve(values.out);
mkdirSync(out, { recursive: true });

let label: string;
let open: Open;
if (application === undefined) {
  label = values.serve ?? "";
  open = (url) => {
    console.log(
      `Open ${url} in ${label} and keep the tab in front until it reports that it is done.`,
    );
    return async () => {};
  };
} else {
  ({ label, open } = openBrowser(application));
}

/** Builds and packs the working tree, as the package tests do. */
function packWorkingTree(): string {
  execFileSync(process.execPath, [join(root, "scripts", "package", "build.ts")], { cwd: root });
  // Outside the worktree, so that the tarball cannot change what Git reports about it.
  const destination = mkdtempSync(join(tmpdir(), "ml-dsa-browser-pack-"));
  execFileSync("npm", ["pack", "--silent", "--ignore-scripts", "--pack-destination", destination], {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
    // npm 10 still runs `prepare` with --ignore-scripts, which would configure the clone's Git.
    env: { ...process.env, GIT_CONFIG: join(destination, "gitconfig") },
  });
  const [name] = readdirSync(destination).filter((file) => file.endsWith(".tgz"));
  if (name === undefined) {
    throw new Error("npm pack wrote no tarball");
  }
  return join(destination, name);
}

// Recorded before the build and the pack can change anything.
const source =
  values.tarball === undefined
    ? {
        revision: command("git", "rev-parse", "HEAD"),
        clean: command("git", "status", "--porcelain", "--untracked-files=normal") === "",
      }
    : {};
const tarball = values.tarball === undefined ? packWorkingTree() : resolve(values.tarball);
const packed = {
  tarball: basename(tarball),
  sha256: createHash("sha256").update(readFileSync(tarball)).digest("hex"),
  ...source,
};
const packageModule = execFileSync("tar", ["-xzOf", tarball, "package/dist/index.js"], {
  maxBuffer: 64 * 1024 * 1024,
});
if (values.tarball === undefined) {
  rmSync(join(tarball, ".."), { recursive: true, force: true });
}

const startedAt = new Date().toISOString();
// A person needs time to open the URL. A launched browser must ask for it within the default.
const collected = await collectReports(
  { packageModule },
  open,
  application === undefined ? { startupMs: null } : {},
);
const finishedAt = new Date().toISOString();

console.log(summarize(label, collected).join("\n"));
const problems = describeProblems(collected);
const wasmBytes = [
  ...new Set(
    collected.pages.flatMap(({ contexts }) =>
      contexts.flatMap((report) => ("wasmBytes" in report ? [report.wasmBytes] : [])),
    ),
  ),
];
const evidence = {
  schema: 1,
  startedAt,
  finishedAt,
  browser: { label, userAgent: collected.pages[0]?.userAgent ?? "" },
  host: {
    os:
      process.platform === "darwin"
        ? `macOS ${command("sw_vers", "-productVersion")} (${command("sw_vers", "-buildVersion")})`
        : `${type()} ${release()}`,
  },
  package: packed,
  wasmBytes,
  problems,
  ...collected,
};
const slug = label
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, "-")
  .replace(/^-|-$/g, "");
// The UTC time of the start keeps each run apart. The flag refuses to overwrite a file anyway.
const time = startedAt.replace(/\.\d+Z$/, "Z").replaceAll(":", "-");
const file = join(out, `${time}-${slug}.json`);
writeFileSync(file, `${JSON.stringify(evidence, null, 2)}\n`, { flag: "wx" });
console.log(`wrote ${relative(process.cwd(), file)}`);
process.exitCode = problems.length > 0 ? 1 : 0;
