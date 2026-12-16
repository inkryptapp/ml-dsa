import { describe, expect, test } from "vitest";

import { loadPinnedInventory, perSet } from "../inventory/inventory.ts";
import type {
  Boundary,
  ParameterSet,
  WycheproofSignSeedCase,
  WycheproofVerifyCase,
} from "../inventory/model.ts";
import { EXPORT_NAMES, freshPackage } from "../package/load.ts";
import { blockWebAssembly, sameBytes } from "../package/private.ts";
import { testVectors } from "./coverage.ts";
import { loadInternal } from "./internal.ts";

const installed = await freshPackage();
// Only the invalid signing records use it, so any WebAssembly call would have to compile first.
const uninitialized = await freshPackage();
const internal = await loadInternal();
const { applicable } = loadPinnedInventory();

type Ids = Readonly<Record<ParameterSet, number[]>>;

/** Collects the IDs of the records with one outcome, counted apart from the record totals. */
function ids(): Ids {
  return { "ML-DSA-44": [], "ML-DSA-65": [], "ML-DSA-87": [] };
}

function counts(collected: Ids): Record<ParameterSet, number> {
  return perSet(
    collected["ML-DSA-44"].length,
    collected["ML-DSA-65"].length,
    collected["ML-DSA-87"].length,
  );
}

describe("Wycheproof sign_seed", { shuffle: false }, () => {
  const rejectedContext = ids();
  const rejectedSeed = ids();
  const suppliedRandomness = ids();
  const publiclyVerified = ids();
  const verifiedByMu = ids();

  function checkRejected(vector: WycheproofSignSeedCase): Boundary {
    const { parameterSet: set, caseId } = vector.location;
    const { privateSeed: seed, publicKey, msg: message } = vector;
    if (message === undefined) {
      throw new Error("invalid signing record without msg");
    }
    const context = vector.ctx ?? new Uint8Array();
    const randomness = vector.rnd ?? new Uint8Array(32);
    const validSeed = seed.length === 32;
    if (validSeed) {
      expect(installed[EXPORT_NAMES[set]].keygen(seed)).toEqual(publicKey);
    }

    const { compiled, instances } = blockWebAssembly();
    const { keygen, sign } = uninitialized[EXPORT_NAMES[set]];
    expect(() => sign({ seed, message, context, randomness })).toThrow(RangeError);
    if (!validSeed) {
      expect(() => keygen(seed)).toThrow(RangeError);
    }
    expect(compiled).toHaveLength(0);
    expect(instances).toHaveLength(0);
    (validSeed ? rejectedContext : rejectedSeed)[set].push(caseId);
    return "public";
  }

  function checkSigned(vector: WycheproofSignSeedCase): Boundary {
    const { parameterSet: set, caseId } = vector.location;
    const { privateSeed: seed, publicKey, msg: message, rnd, mu, sig } = vector;
    if (publicKey === null || mu === undefined) {
      throw new Error("valid signing record without a public key or mu");
    }
    const context = vector.ctx ?? new Uint8Array();
    const randomness = rnd ?? new Uint8Array(32);
    const { keygen, sign, verify } = installed[EXPORT_NAMES[set]];
    expect(sameBytes(keygen(seed), publicKey), "public key").toBe(true);

    const key = { format: "seed", seed } as const;
    // The module never exposes μ. Signing the supplied μ gives the signature of the message only if
    // both produce the same μ.
    const input = { signatureInterface: "internal", externalMu: true, mu } as const;
    const fromMu = internal.sign(set, { key, input, randomness });
    expect(sameBytes(fromMu, sig), "signature from μ").toBe(true);
    if (message === undefined) {
      expect(internal.verify(set, { publicKey, input, signature: fromMu })).toBe(true);
      verifiedByMu[set].push(caseId);
      return "private-mu";
    }

    let signature: Uint8Array;
    let boundary: Boundary;
    if (rnd === undefined) {
      const pure = { signatureInterface: "external", preHash: "pure", message, context } as const;
      signature = internal.sign(set, { key, input: pure, randomness });
      boundary = "private-deterministic-seed";
    } else {
      signature = sign({ seed, message, context, randomness });
      boundary = "public";
      suppliedRandomness[set].push(caseId);
    }
    expect(sameBytes(signature, sig), "signature").toBe(true);
    expect(verify({ publicKey, message, context, signature })).toBe(true);
    publiclyVerified[set].push(caseId);
    return boundary;
  }

  testVectors(
    applicable.filter((vector) => vector.kind === "wycheproof-sign-seed"),
    {
      "Wycheproof sign_seed testvectors_v1, public": perSet(5),
      "Wycheproof sign_seed testvectors_v1, private-deterministic-seed": perSet(73, 83, 74),
      "Wycheproof sign_seed testvectors_v1, private-mu": perSet(8, 17, 17),
    },
    (vector) => (vector.result === "invalid" ? checkRejected(vector) : checkSigned(vector)),
  );

  test("rejects 12 records before WebAssembly, for the context or the seed length", () => {
    expect(rejectedContext).toEqual({ "ML-DSA-44": [5], "ML-DSA-65": [5], "ML-DSA-87": [5] });
    expect(rejectedSeed).toEqual({
      "ML-DSA-44": [84, 85, 86],
      "ML-DSA-65": [91, 92, 93],
      "ML-DSA-87": [82, 83, 84],
    });
  });

  test("signs publicly with the supplied randomness of 90, 109 and 100", () => {
    expect(suppliedRandomness).toEqual({
      "ML-DSA-44": [90],
      "ML-DSA-65": [109],
      "ML-DSA-87": [100],
    });
  });

  test("publicly verifies all 233 generated pure signatures", () => {
    expect(counts(publiclyVerified)).toEqual(perSet(74, 84, 75));
  });

  test("verifies all 42 signatures of records without a message from μ", () => {
    expect(counts(verifiedByMu)).toEqual(perSet(8, 17, 17));
  });
});

describe("Wycheproof verify", { shuffle: false }, () => {
  const accepted = ids();
  const rejected = ids();
  const overlongContext = ids();

  function check({ location, publicKey, msg, ctx, sig, result }: WycheproofVerifyCase): Boundary {
    const { parameterSet: set, caseId } = location;
    if (msg === undefined) {
      throw new Error("verify record without msg");
    }
    const context = ctx ?? new Uint8Array();
    const verify = () =>
      installed[EXPORT_NAMES[set]].verify({ publicKey, message: msg, context, signature: sig });
    if (context.length > 255) {
      expect(result).toBe("invalid");
      expect(verify).toThrow(RangeError);
      overlongContext[set].push(caseId);
    } else {
      const valid = verify();
      expect(valid).toBe(result === "valid");
      (valid ? accepted : rejected)[set].push(caseId);
    }
    return "public";
  }

  testVectors(
    applicable.filter((vector) => vector.kind === "wycheproof-verify"),
    { "Wycheproof verify testvectors_v1, public": perSet(180, 210, 241) },
    check,
  );

  test("returns true for 227, throws RangeError for 15 and returns false for 389", () => {
    expect(counts(accepted)).toEqual(perSet(77, 79, 71));
    expect(counts(overlongContext)).toEqual(perSet(5));
    expect(counts(rejected)).toEqual(perSet(98, 126, 165));
  });

  test("accepts ML-DSA-87 MissingReduction 240 and rejects 241", () => {
    expect(accepted["ML-DSA-87"]).toContain(240);
    expect(rejected["ML-DSA-87"]).toContain(241);
  });
});
