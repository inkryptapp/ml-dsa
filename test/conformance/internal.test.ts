import { describe, expect, test } from "vitest";

import { PARAMETER_SETS } from "../inventory/model.ts";
import { EXPORT_NAMES, freshPackage } from "../package/load.ts";
import { loadInternal } from "./internal.ts";

const installed = await freshPackage();
const internal = await loadInternal();

const seed = Uint8Array.from({ length: 32 }, (_, index) => index);
const randomness = seed.map((byte) => 255 - byte);
const message = Uint8Array.of(1, 2, 3);
const context = Uint8Array.of(0, 255);
const pure = { signatureInterface: "external", preHash: "pure", message, context } as const;
const formatted = {
  signatureInterface: "internal",
  externalMu: false,
  message: Uint8Array.of(0, context.length, ...context, ...message),
} as const;

describe.for(PARAMETER_SETS)("%s internal operations", (set) => {
  const { keygen, sign, verify } = installed[EXPORT_NAMES[set]];
  const { publicKey, secretKey } = internal.keygen(set, seed);
  const hedged = sign({ seed, message, context, randomness });

  test("give the public results for public inputs", () => {
    expect(publicKey).toEqual(keygen(seed));
    for (const input of [pure, formatted]) {
      for (const key of [
        { format: "seed", seed } as const,
        { format: "expanded", secretKey } as const,
      ]) {
        expect(internal.sign(set, { key, input, randomness })).toEqual(hedged);
      }
    }
    expect(internal.verify(set, { publicKey, input: formatted, signature: hedged })).toBe(true);
  });

  test("sign with zero randomness and verify only the matching input", () => {
    const mu = {
      signatureInterface: "internal",
      externalMu: true,
      mu: new Uint8Array(64),
    } as const;
    const signature = internal.sign(set, {
      key: { format: "seed", seed },
      input: mu,
      randomness: new Uint8Array(32),
    });

    expect(internal.verify(set, { publicKey, input: mu, signature })).toBe(true);
    const asMessage = {
      signatureInterface: "internal",
      externalMu: false,
      message: mu.mu,
    } as const;
    expect(internal.verify(set, { publicKey, input: asMessage, signature })).toBe(false);
    expect(verify({ publicKey, message: mu.mu, signature })).toBe(false);
  });

  test("reject wrong fixed lengths before C", () => {
    const key = { format: "seed", seed } as const;
    const short = {
      signatureInterface: "internal",
      externalMu: true,
      mu: new Uint8Array(63),
    } as const;
    const expanded = { format: "expanded", secretKey: secretKey.subarray(1) } as const;

    expect(() => internal.sign(set, { key, input: short, randomness })).toThrow("μ must be 64");
    expect(() => internal.verify(set, { publicKey, input: short, signature: hedged })).toThrow(
      "μ must be 64",
    );
    expect(() => internal.sign(set, { key: expanded, input: pure, randomness })).toThrow(
      "expanded secret key must be",
    );
    expect(() =>
      internal.sign(set, { key, input: pure, randomness: randomness.subarray(1) }),
    ).toThrow("randomness must be 32");
  });

  test("fail instead of returning a result that C did not give", () => {
    const signature = hedged.subarray(1);

    expect(() => internal.verify(set, { publicKey, input: formatted, signature })).toThrow(
      "the package did not call",
    );
  });
});
