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
