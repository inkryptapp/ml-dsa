import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** One upstream file, read from disk after its SHA-256 digest matched provenance. */
export interface PinnedFile {
  /** Path relative to the source directory, with `/` separators. */
  readonly path: string;
  readonly upstreamPath: string;
  readonly url: string;
  readonly sha256: string;
  readonly bytes: Uint8Array;
}

export interface PinnedSource {
  readonly repository: string;
  readonly commit: string;
  readonly files: readonly PinnedFile[];
}

/** Handwritten files that sit next to the pinned files and are not themselves pinned. */
const METADATA_FILES = new Set(["provenance.json", "README.md"]);

/**
 * Reads every file listed in `<directory>/provenance.json` and checks its SHA-256 digest.
 * Fails on a missing, changed or unlisted file so that no test runs against altered vectors.
 */
export function readPinnedFiles(directory: string): PinnedSource {
  const manifest = parseProvenance(directory);
  const listed = new Set(manifest.files.map((file) => file.path));
  for (const path of listFiles(directory)) {
    if (!listed.has(path) && !METADATA_FILES.has(path)) {
      throw new Error(`${join(directory, path)}: file is not listed in provenance.json`);
    }
  }

  const files = manifest.files.map((file) => {
    const absolute = join(directory, file.path);
    if (!existsSync(absolute)) {
      throw new Error(`${absolute}: pinned file is missing`);
    }
    const bytes = new Uint8Array(readFileSync(absolute));
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== file.sha256) {
      throw new Error(`${absolute}: SHA-256 must be ${file.sha256} but is ${actual}`);
    }
    return { ...file, bytes };
  });
  return { repository: manifest.repository, commit: manifest.commit, files };
}

function listFiles(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)).split(sep).join("/"));
}

interface ProvenanceEntry {
  readonly path: string;
  readonly upstreamPath: string;
  readonly url: string;
  readonly sha256: string;
}

function parseProvenance(directory: string): {
  repository: string;
  commit: string;
  files: ProvenanceEntry[];
} {
  const path = join(directory, "provenance.json");
  const json: unknown = JSON.parse(readFileSync(path, "utf8"));
  const fail = (detail: string): never => {
    throw new Error(`${path}: ${detail}`);
  };
  if (!isObject(json) || typeof json.repository !== "string" || typeof json.commit !== "string") {
    return fail("expected repository and commit strings");
  }
  if (!/^[0-9a-f]{40}$/.test(json.commit) || !Array.isArray(json.files)) {
    return fail("expected a 40-digit commit and a files array");
  }
  const files = json.files.map((entry: unknown): ProvenanceEntry => {
    if (
      !isObject(entry) ||
      typeof entry.path !== "string" ||
      typeof entry.upstreamPath !== "string" ||
      typeof entry.url !== "string" ||
      typeof entry.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(entry.sha256)
    ) {
      return fail(`malformed file entry ${JSON.stringify(entry)}`);
    }
    return {
      path: entry.path,
      upstreamPath: entry.upstreamPath,
      url: entry.url,
      sha256: entry.sha256,
    };
  });
  return { repository: json.repository, commit: json.commit, files };
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
