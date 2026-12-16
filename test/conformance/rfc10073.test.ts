import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

import type { VerifyOptions } from "../../src/index.ts";
import provenance from "../vectors/rfc10073/provenance.json" with { type: "json" };
import { freshPackage } from "../package/load.ts";
import { flipped } from "../package/verify-cases.ts";
import { type Example, examples, label, message, publicKey, seed } from "./rfc10073.ts";

const { mlDsa87 } = await freshPackage();

test("the RFC 10073 fixture matches its recorded digest", () => {
  const { path, sha256 } = provenance.file;
  const bytes = readFileSync(join(import.meta.dirname, "..", "vectors", "rfc10073", path));

  expect(createHash("sha256").update(bytes).digest("hex")).toBe(sha256);
});

test("keygen derives the RFC 10073 public key from its seed", () => {
  expect(seed).toHaveLength(32);
  expect(publicKey).toHaveLength(2592);
  expect(mlDsa87.keygen(seed)).toEqual(publicKey);
});

/** Each control changes one input of a valid example. `other` is the other example. */
const CONTROLS: readonly (readonly [
  name: string,
  change: (example: Example, other: Example) => Partial<VerifyOptions>,
])[] = [
  ["the original message as the message", () => ({ message })],
  [
    "the application context as the ML-DSA context",
    ({ applicationContext }) => ({ context: applicationContext }),
  ],
  ["no ML-DSA context", () => ({ context: undefined })],
  ["the representative of the other example", (_, other) => ({ message: other.representative })],
  [
    "a second pure ML-DSA prefix",
    ({ representative }) => ({ message: Uint8Array.of(0x00, 0x21, ...label, ...representative) }),
  ],
  [
    "one bit changed in the representative",
    ({ representative }) => ({ message: flipped(representative) }),
  ],
  ["one bit changed in the ML-DSA context", () => ({ context: flipped(label) })],
  ["one bit changed in the public key", () => ({ publicKey: flipped(publicKey) })],
  ["one bit changed in the signature", ({ signature }) => ({ signature: flipped(signature) })],
];

describe.for([
  ["s", examples.s, examples.sWithContext, 0, 130],
  ["sWithContext", examples.sWithContext, examples.s, 71, 201],
] as const)("RFC 10073 %s", ([, example, other, contextLength, representativeLength]) => {
  const { applicationContext, representative, signature } = example;
  const valid: VerifyOptions = { publicKey, message: representative, signature, context: label };

  test("is accepted", () => {
    expect(message).toHaveLength(44);
    expect(label).toHaveLength(33);
    expect(applicationContext).toHaveLength(contextLength);
    expect(representative).toHaveLength(representativeLength);
    expect(signature).toHaveLength(4627);
    expect(mlDsa87.verify(valid)).toBe(true);
  });

  test.for(CONTROLS)("is rejected with %s", ([, change]) => {
    expect(mlDsa87.verify({ ...valid, ...change(example, other) })).toBe(false);
  });
});
