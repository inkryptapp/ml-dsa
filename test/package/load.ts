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

let instances = 0;

/**
 * Imports the root module of the installed package as a new ES module instance, with its own
 * WebAssembly state. A distinct query string makes Node.js evaluate the same file again.
 */
export async function freshPackage(): Promise<Package> {
  instances += 1;
  return import(`${inject("entryUrl")}?instance=${instances}`);
}
