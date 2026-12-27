import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

import ts from "typescript-5.7";
import { describe, expect, inject, test } from "vitest";

import { UPSTREAM_COMMIT } from "../../scripts/wasm/module.ts";
import { mldsaWasmBase64 } from "../../src/generated/mldsa-wasm.ts";

const consumerDir = inject("consumerDir");
const installed = join(consumerDir, "node_modules", "ml-dsa");

/** The independent-build notice that spec #21, Implementation Decision 7 fixes word for word. */
const NOTICE =
  "An independent WebAssembly build of mldsa-native, maintained by inkryptapp. This package is neither published nor endorsed by NIST or pq-code-package.";

const readInstalled = (file: string): string => readFileSync(join(installed, file), "utf8");
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

describe("installed tarball", () => {
  test("contains only the manifest, one root module, its declarations and the documents", () => {
    const files = readdirSync(installed, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(installed, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
      .sort();

    expect(files).toEqual([
      "LICENSE",
      "README.md",
      "THIRD_PARTY_NOTICES",
      "dist/index.d.ts",
      "dist/index.js",
      "package.json",
    ]);
  });

  test("identifies the package and states its independence on npm and in the README", () => {
    const manifest: unknown = JSON.parse(readInstalled("package.json"));

    expect(manifest).toMatchObject({
      name: "ml-dsa",
      description: NOTICE,
      license: "Apache-2.0",
      repository: { type: "git", url: "git+https://github.com/inkryptapp/ml-dsa.git" },
    });
    expect(readInstalled("README.md").startsWith(`# ml-dsa\n\n> ${NOTICE}\n\n`)).toBe(true);
  });

  test("carries the unmodified Apache-2.0 license text", () => {
    // The digest of https://www.apache.org/licenses/LICENSE-2.0.txt.
    expect(sha256(readInstalled("LICENSE"))).toBe(
      "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
    );
  });

  test("carries the upstream notices of the revision it embeds", () => {
    const notices = readInstalled("THIRD_PARTY_NOTICES");
    const [mit] = /^Permission is hereby granted[^]*?\bIN THE SOFTWARE\.$/m.exec(notices) ?? [""];

    expect(notices).toContain(UPSTREAM_COMMIT);
    // The holders that the compiled files name in their headers.
    expect(notices.match(/^Copyright .*$/gm)).toEqual([
      "Copyright (c) The mldsa-native project authors",
      "Copyright (c) The mlkem-native project authors",
    ]);
    // The digest of the same paragraphs, without the final newline, in the section
    // "MIT license for mldsa-native content" of the upstream LICENSE. When UPSTREAM_COMMIT
    // changes, take it from the new revision and review the headers again.
    expect(sha256(mit)).toBe("d276d4e1e9eb2f3cfb55475e84196e3d85760efdcc6e9ed4b0922dc27ca5802d");
  });

  test("exposes only the root ES module, with no runtime dependencies, to Node.js 22 or later", () => {
    const manifest: unknown = JSON.parse(readInstalled("package.json"));

    expect(manifest).toMatchObject({ type: "module", engines: { node: ">=22" } });
    expect(manifest).toHaveProperty("exports", {
      ".": { types: "./dist/index.d.ts", default: "./dist/index.js" },
    });
    // Other entry points, such as a CommonJS `main`, and anything installed alongside.
    for (const field of [
      "main",
      "module",
      "browser",
      "types",
      "typings",
      "imports",
      "bin",
      "dependencies",
      "peerDependencies",
      "optionalDependencies",
      "bundleDependencies",
      "bundledDependencies",
    ]) {
      expect(manifest, field).not.toHaveProperty(field);
    }
  });

  test("runs no code when it is installed and installs on every platform", () => {
    const manifest: unknown = JSON.parse(readInstalled("package.json"));

    for (const field of [
      "scripts.preinstall",
      "scripts.install",
      "scripts.postinstall",
      "os",
      "cpu",
      "libc",
    ]) {
      expect(manifest, field).not.toHaveProperty(field);
    }
  });

  test("declares only the public types and the three parameter sets", () => {
    // A declaration file also exports what it declares without `export`, so check every statement.
    const source = ts.createSourceFile(
      "index.d.ts",
      readInstalled("dist/index.d.ts"),
      ts.ScriptTarget.ES2022,
    );
    const declared = source.statements
      .map((statement) => statement.getText(source))
      .map((text) => /^export (?:interface|declare const) (\w+)\b/.exec(text)?.[1] ?? text);

    expect(declared.sort()).toEqual([
      "MlDsa",
      "SignOptions",
      "VerifyOptions",
      "mlDsa44",
      "mlDsa65",
      "mlDsa87",
    ]);
  });

  test("embeds the committed WebAssembly module in a module that imports nothing", () => {
    const code = readFileSync(join(installed, "dist", "index.js"), "utf8");

    expect(code.split(mldsaWasmBase64)).toHaveLength(2);
    // Static imports and re-exports start a line; dynamic imports and require can be anywhere.
    expect(code).not.toMatch(
      /^\s*import\b|^\s*export\b[^;]*\bfrom\b|\bimport\s*\(|\brequire\s*\(/m,
    );
  });
});
