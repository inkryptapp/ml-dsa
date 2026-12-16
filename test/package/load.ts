import { inject } from "vitest";

import type { ParameterSet } from "../inventory/model.ts";

/** The public module type. Tests load the installed package, never these sources. */
export type Package = typeof import("../../src/index.ts");

/** The package export of each parameter set. */
export const EXPORT_NAMES = {
  "ML-DSA-44": "mlDsa44",
  "ML-DSA-65": "mlDsa65",
  "ML-DSA-87": "mlDsa87",
} as const satisfies Record<ParameterSet, keyof Package>;

const LENGTHS = ["seedBytes", "randomnessBytes", "publicKeyBytes", "signatureBytes"] as const;

/**
 * Checks the runtime shape of a loaded root module. A computed import has no static type, so
 * this check is what lets the result carry the type of the package sources.
 */
function isPackage(loaded: unknown): loaded is Package {
  if (typeof loaded !== "object" || loaded === null) {
    return false;
  }
  return Object.values(EXPORT_NAMES).every((name) => {
    const set: unknown = Reflect.get(loaded, name);
    return (
      typeof set === "object" &&
      set !== null &&
      "sign" in set &&
      typeof set.sign === "function" &&
      "keygen" in set &&
      typeof set.keygen === "function" &&
      "verify" in set &&
      typeof set.verify === "function" &&
      LENGTHS.every((key) => typeof Reflect.get(set, key) === "number")
    );
  });
}

let instances = 0;

/**
 * Imports the root module of the installed package as a new ES module instance, with its own
 * WebAssembly state. A distinct query string makes Node.js evaluate the same file again.
 */
export async function freshPackage(): Promise<Package> {
  instances += 1;
  const loaded: unknown = await import(`${inject("entryUrl")}?instance=${instances}`);
  if (!isPackage(loaded)) {
    throw new Error("the installed package does not export the three parameter sets");
  }
  return loaded;
}
