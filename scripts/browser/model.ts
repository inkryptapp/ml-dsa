// What the browser pages report. The server also sends this file to the browser, so it holds only
// types and constants.
import type { ParameterSet } from "../../test/inventory/model.ts";

export const CONTEXTS = [
  "main thread",
  "dedicated worker",
  "shared worker",
  "service worker",
] as const;
export type Context = (typeof CONTEXTS)[number];

/** Whether the Content-Security-Policy of a response lets its context compile WebAssembly. */
export const POLICIES = ["permitting", "blocking"] as const;
export type Policy = (typeof POLICIES)[number];

/**
 * Both policies allow same-origin scripts, workers and fetches. Only WebAssembly compilation differs.
 * `connect-src` makes a fetch from another origin a violation that the contexts report.
 */
export const CSP: Readonly<Record<Policy, string>> = {
  permitting: "script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'",
  blocking: "script-src 'self'; worker-src 'self'; connect-src 'self'",
};

/**
 * The pages in the order that they run. Each context runs once under each policy, and the page and
 * its workers always have different policies.
 */
export const PAGES: readonly { readonly page: Policy; readonly workers: Policy }[] = [
  { page: "permitting", workers: "blocking" },
  { page: "blocking", workers: "permitting" },
];

/** The checks of each parameter set, in the order that the probe runs them. */
export const OPERATIONS = [
  "lengths",
  "short seed",
  "short signature",
  "keygen",
  "sign",
  "verify",
  "invalid signature",
  "changed context",
] as const;
export type Operation = (typeof OPERATIONS)[number];

/** The operations that need WebAssembly. A blocking policy makes each throw a compilation error. */
export const WASM_OPERATIONS: ReadonlySet<Operation> = new Set([
  "keygen",
  "sign",
  "verify",
  "invalid signature",
  "changed context",
]);

/** Hexadecimal bytes of one pinned ACVP signing case, and the export of its parameter set. */
export interface KnownAnswer {
  readonly set: ParameterSet;
  readonly exportName: "mlDsa44" | "mlDsa65" | "mlDsa87";
  readonly seed: string;
  readonly message: string;
  readonly context: string;
  readonly randomness: string;
  readonly publicKey: string;
  readonly signature: string;
}
export type KnownAnswers = readonly KnownAnswer[];

/** `expected` when the operation returned what the vectors require, or threw a RangeError for a short seed. */
export type Outcome =
  | { readonly set: ParameterSet; readonly operation: Operation; readonly result: "expected" }
  | { readonly set: ParameterSet; readonly operation: Operation; readonly result: "unexpected" }
  | {
      readonly set: ParameterSet;
      readonly operation: Operation;
      readonly result: "threw";
      readonly name: string;
      readonly message: string;
      /** Whether this is a WebAssembly.CompileError that the `WebAssembly.Module` call threw. */
      readonly compilation: boolean;
    };

/** What the probe found in one context after the package was imported. */
export interface Probe {
  readonly secure: boolean;
  /** Size of the first binary given to `WebAssembly.Module`, or null if none was. */
  readonly wasmBytes: number | null;
  readonly outcomes: readonly Outcome[];
  /** Each Content Security Policy violation in the context, as its directive and blocked URL. */
  readonly violations: readonly string[];
}

/** Why a context gave no probe: its worker did not start, the import failed or no reply came. */
export type Failure = "startup" | "import" | "communication";

export type ContextReport = { readonly context: Context; readonly policy: Policy } & (
  | Probe
  | { readonly failure: Failure; readonly message: string }
);

/** What one page posts. `page` is the policy of the page and `workers` that of every worker script. */
export interface PageReport {
  readonly page: Policy;
  readonly workers: Policy;
  readonly userAgent: string;
  readonly contexts: readonly ContextReport[];
}
