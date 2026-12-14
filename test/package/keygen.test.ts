import { runInNewContext } from "node:vm";

import { describe, expect, test } from "vitest";

import { loadPinnedInventory } from "../inventory/inventory.ts";
import { PARAMETER_SETS } from "../inventory/model.ts";
import { freshPackage } from "./load.ts";

const { mlDsa44, mlDsa65, mlDsa87 } = await freshPackage();
const SETS = { "ML-DSA-44": mlDsa44, "ML-DSA-65": mlDsa65, "ML-DSA-87": mlDsa87 } as const;

const keyGenCases = loadPinnedInventory().applicable.flatMap((vector) =>
  vector.kind === "acvp-keygen" ? [vector] : [],
);

describe.for(PARAMETER_SETS)("%s keygen", (name) => {
  const set = SETS[name];
  const cases = keyGenCases.filter((vector) => vector.location.parameterSet === name);

  test("derives the pinned ACVP raw public keys", () => {
    const { keygen } = set;

    expect(cases).toHaveLength(25);
    for (const { seed, publicKey, location } of cases) {
      expect(keygen(seed), `tcId ${location.caseId}`).toEqual(new Uint8Array(publicKey));
    }
  });
});

const zeroSeedCases = loadPinnedInventory().applicable.flatMap((vector) =>
  vector.kind === "wycheproof-sign-seed" &&
  vector.publicKey !== null &&
  vector.privateSeed.length === 32 &&
  vector.privateSeed.every((byte) => byte === 0)
    ? [vector]
    : [],
);

describe.for(PARAMETER_SETS)("%s keygen inputs and outputs", (name) => {
  const { keygen, publicKeyBytes } = SETS[name];
  const [known] = keyGenCases.filter((vector) => vector.location.parameterSet === name);
  if (known === undefined) {
    throw new Error(`no ACVP keyGen case for ${name}`);
  }

  test("accepts the all-zero seed", () => {
    const zero = zeroSeedCases.find((vector) => vector.location.parameterSet === name);

    expect(zero?.publicKey).toBeDefined();
    expect(keygen(new Uint8Array(32))).toEqual(new Uint8Array(zero?.publicKey ?? []));
  });

  test("returns a fresh, independent Uint8Array over its own ArrayBuffer each time", () => {
    const first = keygen(known.seed);
    const second = keygen(known.seed);

    expect(first).not.toBe(second);
    expect(Object.getPrototypeOf(first)).toBe(Uint8Array.prototype);
    expect(first.buffer).toBeInstanceOf(ArrayBuffer);
    expect(first.buffer).not.toBe(second.buffer);
    expect([first.byteOffset, first.buffer.byteLength]).toEqual([0, publicKeyBytes]);
    first.fill(0xff);
    expect(second).toEqual(new Uint8Array(known.publicKey));
    expect(keygen(known.seed)).toEqual(new Uint8Array(known.publicKey));
  });

  test("uses only the bytes of the view and leaves the caller's bytes unchanged", () => {
    const storage = new Uint8Array(64).fill(0xa5);
    storage.set(known.seed, 16);
    const before = storage.slice();

    expect(keygen(storage.subarray(16, 48))).toEqual(new Uint8Array(known.publicKey));
    expect(storage).toEqual(before);
  });

  test("accepts a Node.js Buffer and a Uint8Array from another realm", () => {
    const foreign: unknown = runInNewContext("new Uint8Array(32)");
    if (!ArrayBuffer.isView(foreign) || foreign instanceof Uint8Array) {
      throw new Error("expected a Uint8Array from another realm");
    }
    new Uint8Array(foreign.buffer).set(known.seed);

    expect(keygen(Buffer.from(known.seed))).toEqual(new Uint8Array(known.publicKey));
    // Reflect.apply passes the foreign view without a type assertion.
    expect(Reflect.apply(keygen, undefined, [foreign])).toEqual(new Uint8Array(known.publicKey));
  });
});
