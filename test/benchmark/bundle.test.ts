import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

import { afterAll, beforeAll, expect, test } from "vitest";

import { type Site, gzipBundle, measureSizes } from "../../scripts/benchmark/bundle.ts";
import { LIBRARIES } from "../../scripts/benchmark/model.ts";
import { mldsaWasmBase64 } from "../../src/generated/mldsa-wasm.ts";
import { packedTarball, testSite } from "./fixtures.ts";

let directory: string;
let site: Site;

beforeAll(async () => {
  ({ directory, site } = await testSite());
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

test("the ml-dsa bundle comes from the tarball, not from the project sources", () => {
  const inputs = site.inputs["ml-dsa"];

  expect(inputs).toContain(join("node_modules", "ml-dsa", "dist", "index.js"));
  expect(inputs.filter((path) => /src|\.ts$|^dist/.test(path))).toEqual([]);
  expect(readFileSync(site.bundles["ml-dsa"], "utf8").split(mldsaWasmBase64)).toHaveLength(2);
});

test("each bundle holds its runtime dependencies and imports nothing statically", () => {
  for (const library of LIBRARIES) {
    expect(readFileSync(site.bundles[library], "utf8"), library).not.toMatch(
      /\bfrom\s*["']|\bimport\s*["']/,
    );
  }
  expect(site.inputs.noble.some((path) => path.includes("@noble/hashes"))).toBe(true);
});

test("sizes are the byte counts of the tarball, bundle, gzip and decoded module", async () => {
  const stand = join(directory, "other.tgz");
  writeFileSync(stand, "12345");
  const tarballs = { "ml-dsa": packedTarball(), noble: stand, "mldsa-wasm": stand };
  const sizes = await measureSizes(site, tarballs);

  expect(sizes["ml-dsa"].tarballBytes).toBe(statSync(packedTarball()).size);
  expect(sizes.noble.tarballBytes).toBe(5);
  for (const library of LIBRARIES) {
    const bundle = readFileSync(site.bundles[library]);
    const compressed = gzipBundle(site.bundles[library]);
    expect(sizes[library].bundleBytes).toBe(bundle.length);
    expect(sizes[library].gzipBytes).toBe(compressed.length);
    expect(gunzipSync(compressed).equals(bundle)).toBe(true);
  }
  expect(sizes["ml-dsa"].wasmBytes).toBe(Buffer.from(mldsaWasmBase64, "base64").length);
  // The length of the binary string literal in mldsa-wasm 0.0.4, counted in its source.
  expect(sizes["mldsa-wasm"].wasmBytes).toBe(74_387);
  expect(sizes.noble.wasmBytes).toEqual({
    unavailable: "the library is JavaScript without WebAssembly",
  });
});

test("no WebAssembly is a missing metric for Noble only, and an error for the others", async () => {
  const stub = join(directory, "stub.mjs");
  writeFileSync(stub, "const set = { keygen: () => {} }; export { set as mlDsa44 };");
  const stand = join(directory, "other.tgz");
  writeFileSync(stand, "12345");
  const withoutWasm = { ...site, bundles: { ...site.bundles, "ml-dsa": stub } };

  await expect(
    measureSizes(withoutWasm, { "ml-dsa": stand, noble: stand, "mldsa-wasm": stand }),
  ).rejects.toThrow(/ml-dsa/);
});
