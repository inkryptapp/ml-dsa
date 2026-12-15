import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, test } from "vitest";

import { renderReference, verifyReference } from "../scripts/wasm/module.ts";
import { mldsaWasmBase64 } from "../src/generated/mldsa-wasm.ts";

const rebuilt = Buffer.from(mldsaWasmBase64, "base64");

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** Writes a reference file with the given text and returns its path. */
function referenceFile(text: string): string {
  const directory = mkdtempSync(join(tmpdir(), "mldsa-reference-"));
  temporaryDirectories.push(directory);
  const path = join(directory, "mldsa-wasm.ts");
  writeFileSync(path, text);
  return path;
}

/** Runs verifyReference and asserts that it left the reference file untouched. */
function verifyUnchanged(path: string): () => void {
  return () => {
    const before = { text: readFileSync(path, "utf8"), mtime: statSync(path).mtimeMs };
    try {
      verifyReference(rebuilt, path);
    } finally {
      expect({ text: readFileSync(path, "utf8"), mtime: statSync(path).mtimeMs }).toEqual(before);
    }
  };
}

describe("verify:wasm comparison", () => {
  test("accepts a reference generated from identical bytes", () => {
    expect(verifyUnchanged(referenceFile(renderReference(rebuilt)))).not.toThrow();
  });

  test("rejects a reference with one changed byte, reports where, and keeps the file", () => {
    const changed = Uint8Array.from(rebuilt);
    changed[1000] = (changed[1000] ?? 0) ^ 0x01;
    const path = referenceFile(renderReference(changed));

    const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

    expect(verifyUnchanged(path)).toThrow(
      `rebuilt module differs from ${path} at byte 1000: ` +
        `rebuilt ${rebuilt.length} bytes, SHA-256 ${digest(rebuilt)}; ` +
        `reference ${changed.length} bytes, SHA-256 ${digest(changed)}`,
    );
  });

  test("rejects a truncated reference", () => {
    const path = referenceFile(renderReference(rebuilt.subarray(0, -1)));

    expect(verifyUnchanged(path)).toThrow(`at byte ${rebuilt.length - 1}:`);
  });

  test("rejects matching bytes in text that regeneration would not write", () => {
    const path = referenceFile(renderReference(rebuilt).replace("Do not edit.", "Edited."));

    expect(verifyUnchanged(path)).toThrow(
      /differs from the generated text; run pnpm run build:wasm/,
    );
  });

  test("rejects a reference without the embedded module", () => {
    const path = referenceFile("export {};\n");

    expect(verifyUnchanged(path)).toThrow(/has no mldsaWasmBase64 string/);
  });

  test("the committed reference matches the committed module", () => {
    const committed = fileURLToPath(new URL("../src/generated/mldsa-wasm.ts", import.meta.url));

    expect(verifyUnchanged(committed)).not.toThrow();
  });
});
