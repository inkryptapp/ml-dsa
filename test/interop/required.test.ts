import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "vitest";

import { requiresNative } from "./required.ts";

test("native support is required from the active LTS line on", () => {
  expect(requiresNative("26.15.0")).toBe(true);
  expect(requiresNative("27.0.0")).toBe(true);
  expect(requiresNative("100.0.0")).toBe(true);
  expect(requiresNative("24.14.0")).toBe(false);
  expect(requiresNative("22.24.0")).toBe(false);
});

// Without this row every Node.js job could skip the native checks and still pass.
test("CI tests the active LTS line", () => {
  const path = join(import.meta.dirname, "..", "..", ".github", "workflows", "test.yml");

  expect(readFileSync(path, "utf8")).toMatch(/^ +node: \[.*"lts\/\*".*\]$/m);
});
