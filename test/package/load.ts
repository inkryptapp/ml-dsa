import { inject } from "vitest";

/** The public module type. Tests load the installed package, never these sources. */
export type Package = typeof import("../../src/index.ts");

let instances = 0;

/**
 * Imports the root module of the installed package as a new ES module instance, with its own
 * WebAssembly state. A distinct query string makes Node.js evaluate the same file again.
 */
export async function freshPackage(): Promise<Package> {
  instances += 1;
  return import(`${inject("entryUrl")}?instance=${instances}`);
}
