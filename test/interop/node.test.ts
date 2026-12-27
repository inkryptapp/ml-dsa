import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "vitest";

import { NATIVE_ML_DSA_NODE } from "../../scripts/release/checks.ts";
import { EXPORT_NAMES, freshPackage } from "../package/load.ts";
import { testInterop } from "./suite.ts";
import { runCheck } from "./webcrypto.ts";

const installed = await freshPackage();
const { node } = process.versions;
// Later lines must have native support too, so the requirement holds in CI's `lts/*` job for every
// new LTS line.
const required = Number.parseInt(node, 10) >= NATIVE_ML_DSA_NODE;

testInterop(`Node.js ${node}`, required, (set, check, required) =>
  runCheck({ set, check, mlDsa: installed[EXPORT_NAMES[set]], subtle: crypto.subtle, required }),
);

// Without this row every Node.js job could skip the native checks and still pass.
test("CI tests the active LTS line", () => {
  const path = join(import.meta.dirname, "..", "..", ".github", "workflows", "checks.yml");

  expect(readFileSync(path, "utf8")).toMatch(/^ +- node: lts\/\*$/m);
});
