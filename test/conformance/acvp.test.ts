// Runs every applicable NIST ACVP record against the installed package.
import { describe, expect, test } from "vitest";

import { loadPinnedInventory, perSet } from "../inventory/inventory.ts";
import type {
  AcvpInput,
  AcvpKeyGenCase,
  AcvpSigGenCase,
  AcvpSigVerCase,
  Boundary,
  VectorCase,
} from "../inventory/model.ts";
import { EXPORT_NAMES, freshPackage } from "../package/load.ts";
import { sameBytes } from "../package/private.ts";
import { compareCoverage, type Coverage, testVectors } from "./coverage.ts";
import { loadInternal } from "./internal.ts";

type PureInput = Extract<AcvpInput, { signatureInterface: "external" }>;

/** The signing randomness of deterministic signing. */
const DETERMINISTIC = new Uint8Array(32);

const installed = await freshPackage();
const internal = await loadInternal();

const selected = loadPinnedInventory().applicable.filter(
  (vector) =>
    vector.kind === "acvp-keygen" || vector.kind === "acvp-siggen" || vector.kind === "acvp-sigver",
);

/** The applicable ACVP records of spec #21, Testing Decision 2. */
const EXPECTED: Coverage = {
  "ACVP ML-DSA keyGen FIPS204, keygen": perSet(25),
  "ACVP ML-DSA sigGen FIPS204, private-expanded-key": perSet(30),
  "ACVP ML-DSA sigGen FIPS204, private-formatted-message": perSet(30),
  "ACVP ML-DSA sigGen FIPS204, private-mu": perSet(30),
  "ACVP ML-DSA sigGen FIPS204-tr1, public": perSet(15),
  "ACVP ML-DSA sigGen FIPS204-tr1, private-deterministic-seed": perSet(15),
  "ACVP ML-DSA sigGen FIPS204-tr1, private-expanded-key": perSet(30),
  "ACVP ML-DSA sigGen FIPS204-tr1, private-formatted-message": perSet(60),
  "ACVP ML-DSA sigGen FIPS204-tr1, private-mu": perSet(60),
  "ACVP ML-DSA sigVer FIPS204, public": perSet(15),
  "ACVP ML-DSA sigVer FIPS204, private-formatted-message": perSet(15),
  "ACVP ML-DSA sigVer FIPS204, private-mu": perSet(15),
};

/** The 270 generated pure signatures, by the boundary that signed them. */
const EXPECTED_PUBLICLY_VERIFIED: Coverage = {
  "ACVP ML-DSA sigGen FIPS204, private-expanded-key": perSet(30),
  "ACVP ML-DSA sigGen FIPS204-tr1, public": perSet(15),
  "ACVP ML-DSA sigGen FIPS204-tr1, private-deterministic-seed": perSet(15),
  "ACVP ML-DSA sigGen FIPS204-tr1, private-expanded-key": perSet(30),
};
const publiclyVerified = new Set<VectorCase>();

/** Compares complete values. The `toEqual` diff of such long arrays makes mass failures take minutes. */
function expectBytes(name: string, actual: Uint8Array, expected: Uint8Array): void {
  expect(sameBytes(actual, expected), `${name} matches the pinned bytes`).toBe(true);
}

function checkKeyGen({ location, seed, publicKey, secretKey }: AcvpKeyGenCase): Boundary {
  const set = location.parameterSet;
  expectBytes("public key", installed[EXPORT_NAMES[set]].keygen(seed), publicKey);
  const keys = internal.keygen(set, seed);
  expectBytes("internal public key", keys.publicKey, publicKey);
  expectBytes("expanded secret key", keys.secretKey, secretKey);
  return "keygen";
}

/** Signs at the highest boundary that accepts the record's key and randomness. */
function signPure(
  { location, key, rnd }: AcvpSigGenCase,
  input: PureInput,
): { readonly signature: Uint8Array; readonly boundary: Boundary } {
  const set = location.parameterSet;
  if (key.format === "seed" && rnd !== undefined) {
    const { message, context } = input;
    const { sign } = installed[EXPORT_NAMES[set]];
    return {
      signature: sign({ seed: key.seed, message, context, randomness: rnd }),
      boundary: "public",
    };
  }
  return {
    signature: internal.sign(set, { key, input, randomness: rnd ?? DETERMINISTIC }),
    boundary: key.format === "seed" ? "private-deterministic-seed" : "private-expanded-key",
  };
}

function checkSigGen(vector: AcvpSigGenCase): Boundary {
  const { location, key, input, rnd, publicKey } = vector;
  const set = location.parameterSet;
  if (input.signatureInterface === "external") {
    const { signature, boundary } = signPure(vector, input);
    expectBytes("signature", signature, vector.signature);
    const { message, context } = input;
    const { verify } = installed[EXPORT_NAMES[set]];
    expect(verify({ publicKey, message, context, signature })).toBe(true);
    publiclyVerified.add(vector);
    return boundary;
  }
  const signature = internal.sign(set, { key, input, randomness: rnd ?? DETERMINISTIC });
  expectBytes("signature", signature, vector.signature);
  expect(internal.verify(set, { publicKey, input, signature })).toBe(true);
  return input.externalMu ? "private-mu" : "private-formatted-message";
}

function checkSigVer(vector: AcvpSigVerCase): Boundary {
  const { location, publicKey, input, signature, testPassed } = vector;
  const set = location.parameterSet;
  if (input.signatureInterface === "external") {
    const { message, context } = input;
    const { verify } = installed[EXPORT_NAMES[set]];
    expect(verify({ publicKey, message, context, signature })).toBe(testPassed);
    return "public";
  }
  expect(internal.verify(set, { publicKey, input, signature })).toBe(testPassed);
  return input.externalMu ? "private-mu" : "private-formatted-message";
}

// The last test needs the results of the others.
describe("ACVP", { shuffle: false }, () => {
  testVectors(selected, EXPECTED, (vector) => {
    switch (vector.kind) {
      case "acvp-keygen":
        return checkKeyGen(vector);
      case "acvp-siggen":
        return checkSigGen(vector);
      case "acvp-sigver":
        return checkSigVer(vector);
    }
  });

  test("verifies every generated pure signature publicly", () => {
    const pure = selected.filter(
      (vector) => vector.kind === "acvp-siggen" && vector.input.signatureInterface === "external",
    );
    const { problems } = compareCoverage(pure, publiclyVerified, EXPECTED_PUBLICLY_VERIFIED);
    expect(problems).toEqual([]);
  });
});
