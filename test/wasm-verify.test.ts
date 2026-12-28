import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, test } from "vitest";

import { renderReference, verifyPackedModule, verifyReference } from "../scripts/wasm/module.ts";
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

describe("verify:wasm --tarball comparison", () => {
  const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const packed = (bytes: Uint8Array) =>
    `const bytes = decode("${Buffer.from(bytes).toString("base64")}");\nexport { bytes };\n`;

  test("accepts a packed module that embeds the rebuilt bytes", () => {
    expect(() => verifyPackedModule(rebuilt, packed(rebuilt), "a.tgz")).not.toThrow();
  });

  test("rejects one changed byte, reports where and how to pack again", () => {
    const changed = Uint8Array.from(rebuilt);
    changed[1000] = (changed[1000] ?? 0) ^ 0x01;

    expect(() => verifyPackedModule(rebuilt, packed(changed), "a.tgz")).toThrow(
      `rebuilt module differs from a.tgz at byte 1000: ` +
        `rebuilt ${rebuilt.length} bytes, SHA-256 ${digest(rebuilt)}; ` +
        `packed ${changed.length} bytes, SHA-256 ${digest(changed)}; ` +
        "run pnpm run build and pack again",
    );
  });

  test("rejects an encoding that the package cannot decode", () => {
    expect(mldsaWasmBase64).toMatch(/==$/);
    const code = `const bytes = decode("${mldsaWasmBase64.slice(0, -1)}");\n`;

    expect(() => verifyPackedModule(rebuilt, code, "a.tgz")).toThrow();
  });

  test("rejects extra bytes before the module", () => {
    const extended = Buffer.concat([Buffer.alloc(3), rebuilt]);

    expect(() => verifyPackedModule(rebuilt, packed(extended), "a.tgz")).toThrow(
      "rebuilt module differs from a.tgz at byte 1:",
    );
  });

  test.each([
    ["no module", "export {};\n", 0],
    ["a second module", packed(rebuilt) + packed(rebuilt.subarray(0, 100)), 2],
  ])("rejects a package with %s", (_, code, count) => {
    expect(() => verifyPackedModule(rebuilt, code, "a.tgz")).toThrow(
      `a.tgz embeds ${count} WebAssembly modules, expected 1`,
    );
  });
});
