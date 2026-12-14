import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import { assertSameBytes, checkModule, renderReference } from "../scripts/wasm/module.ts";
import { mldsaWasmBase64 } from "../src/generated/mldsa-wasm.ts";

const reference = Buffer.from(mldsaWasmBase64, "base64");

describe("verify:wasm comparison", () => {
  test("accepts an identical rebuild", () => {
    expect(() => assertSameBytes(Uint8Array.from(reference), reference)).not.toThrow();
  });

  test("rejects a reference with one changed byte and reports where", () => {
    const changed = Uint8Array.from(reference);
    changed[1000] ^= 0x01;
    expect(() => assertSameBytes(reference, changed)).toThrow(/differs .* at byte 1000:/);
  });

  test("rejects a truncated reference", () => {
    expect(() => assertSameBytes(reference, reference.subarray(0, -1))).toThrow(
      new RegExp(`at byte ${reference.length - 1}:`),
    );
  });

  test("the committed file is exactly what regeneration writes", () => {
    const committed = readFileSync(
      new URL("../src/generated/mldsa-wasm.ts", import.meta.url),
      "utf8",
    );
    expect(committed).toBe(renderReference(reference));
  });

  test("the committed module passes the rebuild checks", () => {
    expect(checkModule(reference).pages).toBe(21);
  });
});
