import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { readPinnedFiles } from "./pinned-files.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function sourceDirectory(files: Record<string, string>): string {
  const directory = mkdtempSync(join(tmpdir(), "pinned-files-"));
  temporaryDirectories.push(directory);
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(join(directory, path, ".."), { recursive: true });
    writeFileSync(join(directory, path), contents);
  }
  return directory;
}

// SHA-256 of the three ASCII bytes "abc" (FIPS 180-2, Appendix B.1).
const ABC_SHA256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

function provenance(files: { path: string; sha256: string }[]): string {
  return JSON.stringify({
    repository: "https://example.test/upstream",
    commit: "0123456789abcdef0123456789abcdef01234567",
    files: files.map((file) => ({
      ...file,
      upstreamPath: `upstream/${file.path}`,
      url: `https://example.test/raw/${file.path}`,
    })),
  });
}

describe("readPinnedFiles", () => {
  test("returns the bytes of every listed file with its provenance", () => {
    const directory = sourceDirectory({
      "provenance.json": provenance([{ path: "suite/a.json", sha256: ABC_SHA256 }]),
      "README.md": "notice",
      "suite/a.json": "abc",
    });

    const pinned = readPinnedFiles(directory);

    expect(pinned.commit).toBe("0123456789abcdef0123456789abcdef01234567");
    expect(pinned.files).toHaveLength(1);
    expect(pinned.files[0]?.path).toBe("suite/a.json");
    expect(pinned.files[0]?.url).toBe("https://example.test/raw/suite/a.json");
    expect(new TextDecoder().decode(pinned.files[0]?.bytes)).toBe("abc");
  });

  test("rejects a changed byte and names the file and both digests", () => {
    const directory = sourceDirectory({
      "provenance.json": provenance([{ path: "suite/a.json", sha256: ABC_SHA256 }]),
      "suite/a.json": "abd",
    });

    expect(() => readPinnedFiles(directory)).toThrow(
      new RegExp(`suite/a\\.json.*${ABC_SHA256}.*[0-9a-f]{64}`),
    );
  });

  test("rejects a listed file that is missing", () => {
    const directory = sourceDirectory({
      "provenance.json": provenance([{ path: "suite/a.json", sha256: ABC_SHA256 }]),
    });

    expect(() => readPinnedFiles(directory)).toThrow(/suite\/a\.json.*missing/);
  });

  test("rejects a JSON file that provenance does not list", () => {
    const directory = sourceDirectory({
      "provenance.json": provenance([{ path: "suite/a.json", sha256: ABC_SHA256 }]),
      "suite/a.json": "abc",
      "suite/extra.json": "{}",
    });

    expect(() => readPinnedFiles(directory)).toThrow(/suite\/extra\.json.*not listed/);
  });
});

describe("committed vectors", () => {
  test.each([
    [
      "acvp",
      "https://github.com/usnistgov/ACVP-Server",
      "c719d09ba78c58c8a2083f0967c23fafb2e088bc",
      10,
    ],
    [
      "wycheproof",
      "https://github.com/C2SP/wycheproof",
      "c0cfeee0654850a5f407628a00381e6e685227cd",
      10,
    ],
  ])("%s files match their pinned commit and digests", (name, repository, commit, count) => {
    const pinned = readPinnedFiles(join(import.meta.dirname, "..", "vectors", name));

    expect(pinned.repository).toBe(repository);
    expect(pinned.commit).toBe(commit);
    expect(pinned.files).toHaveLength(count);
    for (const file of pinned.files) {
      expect(file.url).toBe(
        `${repository.replace("github.com", "raw.githubusercontent.com")}/${commit}/${file.upstreamPath}`,
      );
    }
  });
});
