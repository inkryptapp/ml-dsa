// Packs the package, bundles the three libraries and the benchmark page, and counts their bytes.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { constants, gzipSync } from "node:zlib";

import { type BuildOptions, build } from "rolldown";

import { withLibrary } from "./adapters.ts";
import { type Library, type Metric, type Sizes, wasmMetric } from "./model.ts";
import { observeWasm } from "./observe-wasm.ts";

const root = join(import.meta.dirname, "..", "..");

/** The packages that package.json pins from the registry. */
export const REGISTRY_PACKAGES = {
  noble: "@noble/post-quantum",
  "mldsa-wasm": "mldsa-wasm",
} as const satisfies Partial<Record<Library, string>>;

/** What an application would import to use all three parameter sets. */
const ENTRIES: Record<Library, string> = {
  "ml-dsa": 'export { mlDsa44, mlDsa65, mlDsa87 } from "ml-dsa";\n',
  noble: 'export { ml_dsa44, ml_dsa65, ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";\n',
  "mldsa-wasm": 'export { default } from "mldsa-wasm";\n',
};

/** The same for every library, and recorded in the exported metadata. */
export const BUNDLER_OPTIONS = {
  platform: "browser",
  // mldsa-wasm imports this Node.js module only when it runs in Node.js.
  external: ["module"],
  transform: { target: "es2022" },
  output: { format: "esm", minify: true },
} as const satisfies BuildOptions;

export const GZIP_OPTIONS = { level: constants.Z_BEST_COMPRESSION } as const;

export const gzipBundle = (path: string) => gzipSync(readFileSync(path), GZIP_OPTIONS);

export interface Site {
  /** The directory to serve. */
  readonly directory: string;
  readonly bundles: Readonly<Record<Library, string>>;
  /** The files in each bundle, relative to the working directory. */
  readonly inputs: Readonly<Record<Library, readonly string[]>>;
}

/**
 * Extracts the ml-dsa tarball below `work` and writes the production bundles there. `work` must be
 * inside the project, so that the entries find the other two libraries in its node_modules.
 */
export async function buildSite(tarball: string, work: string): Promise<Site> {
  const installed = join(work, "node_modules", "ml-dsa");
  mkdirSync(installed, { recursive: true });
  execFileSync("tar", ["-xzf", tarball, "-C", installed, "--strip-components=1"]);
  // Without its own manifest the directory belongs to the project, whose name is also ml-dsa, and
  // the import would resolve to the project's dist.
  writeFileSync(join(work, "package.json"), JSON.stringify({ private: true, type: "module" }));

  const directory = join(work, "site");
  const write = async (name: string, input: string) => {
    const file = join(directory, `${name}.js`);
    const { output } = await build({
      ...BUNDLER_OPTIONS,
      cwd: work,
      input,
      output: { ...BUNDLER_OPTIONS.output, file },
    });
    const modules = output.flatMap((chunk) => (chunk.type === "chunk" ? chunk.moduleIds : []));
    return { file, inputs: modules.map((module) => relative(work, module)) };
  };
  const writeLibrary = (library: Library) => {
    const entry = join(work, `${library}.entry.js`);
    writeFileSync(entry, ENTRIES[library]);
    return write(library, entry);
  };
  const built = {
    "ml-dsa": await writeLibrary("ml-dsa"),
    noble: await writeLibrary("noble"),
    "mldsa-wasm": await writeLibrary("mldsa-wasm"),
  };
  await write("page", join(import.meta.dirname, "page.ts"));
  await write("worker", join(import.meta.dirname, "worker.ts"));
  return {
    directory,
    bundles: {
      "ml-dsa": built["ml-dsa"].file,
      noble: built.noble.file,
      "mldsa-wasm": built["mldsa-wasm"].file,
    },
    inputs: {
      "ml-dsa": built["ml-dsa"].inputs,
      noble: built.noble.inputs,
      "mldsa-wasm": built["mldsa-wasm"].inputs,
    },
  };
}

async function wasmBytes(library: Library, bundle: string): Promise<Metric> {
  const { observation, restore } = observeWasm();
  try {
    await withLibrary(library, pathToFileURL(bundle).href, "ML-DSA-44", async ({ keygen }) => {
      await keygen();
    });
  } finally {
    restore();
  }
  return wasmMetric(library, observation.binaryBytes[0]);
}

export async function measureSizes(
  site: Site,
  tarballs: Readonly<Record<Library, string>>,
): Promise<Record<Library, Sizes>> {
  const measure = async (library: Library): Promise<Sizes> => ({
    tarballBytes: statSync(tarballs[library]).size,
    bundleBytes: statSync(site.bundles[library]).size,
    gzipBytes: gzipBundle(site.bundles[library]).length,
    wasmBytes: await wasmBytes(library, site.bundles[library]),
  });
  return {
    "ml-dsa": await measure("ml-dsa"),
    noble: await measure("noble"),
    "mldsa-wasm": await measure("mldsa-wasm"),
  };
}

/** Runs `npm pack` for a directory or a registry package and returns the path of its tarball. */
function pack(spec: string, destination: string): string {
  rmSync(destination, { recursive: true, force: true });
  mkdirSync(destination, { recursive: true });
  execFileSync(
    "npm",
    ["pack", spec, "--silent", "--ignore-scripts", "--pack-destination", destination],
    {
      cwd: root,
      stdio: ["ignore", "ignore", "inherit"],
      // npm 10 still runs `prepare` with --ignore-scripts, which would configure the clone's Git.
      env: { ...process.env, GIT_CONFIG: `${destination}.gitconfig` },
    },
  );
  const [tarball] = readdirSync(destination);
  if (tarball === undefined) {
    throw new Error(`npm pack ${spec} wrote no tarball`);
  }
  return join(destination, tarball);
}

/** Builds and packs this package, and downloads the tarballs of the pinned registry packages. */
export function packLibraries(directory: string): Record<Library, string> {
  execFileSync(process.execPath, [join(root, "scripts", "package", "build.ts")], { cwd: root });
  const registry = (library: keyof typeof REGISTRY_PACKAGES) => {
    const { name, version } = installedManifest(
      join(root, "node_modules", REGISTRY_PACKAGES[library]),
    );
    return pack(`${name}@${version}`, join(directory, library));
  };
  return {
    "ml-dsa": pack(".", join(directory, "ml-dsa")),
    noble: registry("noble"),
    "mldsa-wasm": registry("mldsa-wasm"),
  };
}

/** Reads the name and version of the package in an installed directory. */
export function installedManifest(directory: string): { name: string; version: string } {
  const { name, version }: { name: string; version: string } = JSON.parse(
    readFileSync(join(directory, "package.json"), "utf8"),
  );
  return { name, version };
}
