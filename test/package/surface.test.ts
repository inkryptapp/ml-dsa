import { afterAll, afterEach, describe, expect, test } from "vitest";

import { freshPackage } from "./load.ts";

const LENGTHS = {
  mlDsa44: { seedBytes: 32, randomnessBytes: 32, publicKeyBytes: 1312, signatureBytes: 2420 },
  mlDsa65: { seedBytes: 32, randomnessBytes: 32, publicKeyBytes: 1952, signatureBytes: 3309 },
  mlDsa87: { seedBytes: 32, randomnessBytes: 32, publicKeyBytes: 2592, signatureBytes: 4627 },
} as const;

/** Every member the public contract allows. The tests of each operation prove it exists. */
const MEMBERS = [...Object.keys(LENGTHS.mlDsa44), "keygen", "sign", "verify"];

// A spread copy would miss the non-enumerable constructors, so name each replaced member.
const original = {
  Module: WebAssembly.Module,
  Instance: WebAssembly.Instance,
  compile: WebAssembly.compile,
  compileStreaming: WebAssembly.compileStreaming,
  instantiate: WebAssembly.instantiate,
  instantiateStreaming: WebAssembly.instantiateStreaming,
};
afterEach(() => Object.assign(WebAssembly, original));
afterAll(() => {
  expect(WebAssembly.Module).toBe(original.Module);
  expect(WebAssembly.Instance).toBe(original.Instance);
});

/** Makes every way to compile or instantiate WebAssembly throw. */
function blockWebAssembly(): void {
  const blocked = () => {
    throw new Error("WebAssembly is blocked");
  };
  Object.assign(WebAssembly, {
    Module: blocked,
    Instance: blocked,
    compile: blocked,
    compileStreaming: blocked,
    instantiate: blocked,
    instantiateStreaming: blocked,
  });
}

describe("installed package", () => {
  test("exports only mlDsa44, mlDsa65 and mlDsa87", async () => {
    const exports = await freshPackage();

    expect(Object.keys(exports).sort()).toEqual(["mlDsa44", "mlDsa65", "mlDsa87"]);
  });

  test("exposes only the byte lengths and the operations, without compiling WebAssembly", async () => {
    blockWebAssembly();
    const exports = await freshPackage();

    for (const name of ["mlDsa44", "mlDsa65", "mlDsa87"] as const) {
      const lengths = LENGTHS[name];
      const set = exports[name];
      expect(MEMBERS, name).toEqual(expect.arrayContaining(Object.keys(set)));
      expect(set, name).toMatchObject(lengths);
    }
  });
});
