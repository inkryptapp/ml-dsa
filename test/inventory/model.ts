/**
 * Shared vocabulary for the conformance vector inventory. The inventory parses, joins,
 * classifies and counts pinned records. It executes no cryptography.
 */

export const PARAMETER_SETS = ["ML-DSA-44", "ML-DSA-65", "ML-DSA-87"] as const;
export type ParameterSet = (typeof PARAMETER_SETS)[number];

/** The highest boundary that checks a case's complete expected answer (spec #21, Testing Decision 2). */
export const BOUNDARIES = [
  "public",
  "keygen",
  "private-deterministic-seed",
  "private-expanded-key",
  "private-formatted-message",
  "private-mu",
] as const;
export type Boundary = (typeof BOUNDARIES)[number];

/** Why a pinned record is outside this package's scope. */
export type Exclusion = "hashml-dsa" | "private-key-import";

export interface CaseLocation {
  readonly source: "ACVP" | "Wycheproof";
  /** Repository-relative path of the pinned file that holds the case. */
  readonly file: string;
  readonly suite: string;
  readonly revision: string;
  readonly parameterSet: ParameterSet;
  readonly group: string;
  readonly caseId: number;
}

/** The ML-DSA input form of an ACVP signing or verification case. */
export type AcvpInput =
  | {
      readonly signatureInterface: "external";
      readonly preHash: "pure";
      readonly message: Uint8Array;
      readonly context: Uint8Array;
    }
  /** FIPS 204 M′, used verbatim. */
  | {
      readonly signatureInterface: "internal";
      readonly externalMu: false;
      readonly message: Uint8Array;
    }
  | { readonly signatureInterface: "internal"; readonly externalMu: true; readonly mu: Uint8Array };

export type AcvpSigningKey =
  | { readonly format: "seed"; readonly seed: Uint8Array }
  | { readonly format: "expanded"; readonly secretKey: Uint8Array };

interface CaseBase {
  readonly location: CaseLocation;
  readonly boundary: Boundary;
}

export interface AcvpKeyGenCase extends CaseBase {
  readonly kind: "acvp-keygen";
  readonly seed: Uint8Array;
  readonly publicKey: Uint8Array;
  readonly secretKey: Uint8Array;
}

export interface AcvpSigGenCase extends CaseBase {
  readonly kind: "acvp-siggen";
  /** The group's `keyFormat`; FIPS204 groups have none and always supply `sk`. */
  readonly keyFormat: "seed" | "expanded" | undefined;
  readonly deterministic: boolean;
  readonly key: AcvpSigningKey;
  readonly input: AcvpInput;
  /** Supplied randomness; absent exactly when `deterministic` is true. */
  readonly rnd: Uint8Array | undefined;
  readonly signature: Uint8Array;
  /** Verification key taken from `internalProjection.json`. */
  readonly publicKey: Uint8Array;
}

export interface AcvpSigVerCase extends CaseBase {
  readonly kind: "acvp-sigver";
  readonly publicKey: Uint8Array;
  readonly input: AcvpInput;
  readonly signature: Uint8Array;
  readonly testPassed: boolean;
}

interface WycheproofCaseBase extends CaseBase {
  readonly comment: string;
  readonly flags: readonly string[];
  readonly result: "valid" | "invalid";
  /** `undefined` when the record has no `msg`; an empty array when `msg` is empty. */
  readonly msg: Uint8Array | undefined;
  readonly ctx: Uint8Array | undefined;
  readonly sig: Uint8Array;
}

export interface WycheproofSignSeedCase extends WycheproofCaseBase {
  readonly kind: "wycheproof-sign-seed";
  readonly privateSeed: Uint8Array;
  /** `null` for groups whose seed has the wrong length. */
  readonly publicKey: Uint8Array | null;
  readonly rnd: Uint8Array | undefined;
  readonly mu: Uint8Array | undefined;
}

export interface WycheproofVerifyCase extends WycheproofCaseBase {
  readonly kind: "wycheproof-verify";
  readonly publicKey: Uint8Array;
}

export type VectorCase =
  | AcvpKeyGenCase
  | AcvpSigGenCase
  | AcvpSigVerCase
  | WycheproofSignSeedCase
  | WycheproofVerifyCase;

export interface ExcludedCase {
  readonly location: CaseLocation;
  readonly reason: Exclusion;
}

export interface Inventory {
  readonly applicable: readonly VectorCase[];
  readonly excluded: readonly ExcludedCase[];
}

/** Parsed contents of one pinned file, labelled with its repository-relative path. */
export interface ParsedFile {
  readonly path: string;
  readonly json: unknown;
}

/** As much of a case's location as is known where a failure is detected. */
export type PartialLocation = { readonly file: string } & {
  readonly [K in keyof CaseLocation]?: CaseLocation[K] | undefined;
};

/** An inventory failure that names as much of the case's location as is known. */
export class InventoryError extends Error {
  constructor(where: PartialLocation, detail: string) {
    super(`${formatLocation(where)}: ${detail}`);
    this.name = "InventoryError";
  }
}

export function formatLocation(where: PartialLocation): string {
  const suite = [where.source, where.suite, where.revision].filter(Boolean).join(" ");
  const parts = [
    suite,
    where.parameterSet,
    where.group,
    where.caseId === undefined ? undefined : `tcId ${where.caseId}`,
  ];
  return [where.file, ...parts.filter(Boolean)].join(", ");
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isParameterSet(value: unknown): value is ParameterSet {
  return PARAMETER_SETS.some((set) => set === value);
}

/** Reads typed fields from one JSON object and reports failures at a fixed location. */
export class Fields {
  readonly #object: Record<string, unknown>;
  readonly #where: PartialLocation;
  readonly #what: string;

  constructor(value: unknown, where: PartialLocation, what: string) {
    if (!isObject(value)) {
      throw new InventoryError(where, `${what} must be a JSON object`);
    }
    this.#object = value;
    this.#where = where;
    this.#what = what;
  }

  fail(detail: string): never {
    throw new InventoryError(this.#where, detail);
  }

  /** Rejects any field outside `required` and `optional`, and any missing required field. */
  expectKeys(required: readonly string[], optional: readonly string[] = []): void {
    for (const key of required) {
      if (!(key in this.#object)) {
        this.fail(`${this.#what} is missing field "${key}"`);
      }
    }
    for (const key of Object.keys(this.#object)) {
      if (!required.includes(key) && !optional.includes(key)) {
        this.fail(`${this.#what} has unexpected field "${key}"`);
      }
    }
  }

  has(key: string): boolean {
    return key in this.#object;
  }

  get(key: string): unknown {
    return this.#object[key];
  }

  string(key: string): string {
    const value = this.#object[key];
    return typeof value === "string"
      ? value
      : this.fail(`${this.#what} field "${key}" must be a string`);
  }

  integer(key: string): number {
    const value = this.#object[key];
    return Number.isSafeInteger(value) && typeof value === "number"
      ? value
      : this.fail(`${this.#what} field "${key}" must be an integer`);
  }

  boolean(key: string): boolean {
    const value = this.#object[key];
    return typeof value === "boolean"
      ? value
      : this.fail(`${this.#what} field "${key}" must be a boolean`);
  }

  array(key: string): unknown[] {
    const value = this.#object[key];
    return Array.isArray(value)
      ? value
      : this.fail(`${this.#what} field "${key}" must be an array`);
  }

  bytes(key: string): Uint8Array {
    const hex = this.string(key);
    if (!/^(?:[0-9a-fA-F]{2})*$/.test(hex)) {
      this.fail(`${this.#what} field "${key}" must be an even-length hex string`);
    }
    return new Uint8Array(Buffer.from(hex, "hex"));
  }

  optionalBytes(key: string): Uint8Array | undefined {
    return this.has(key) ? this.bytes(key) : undefined;
  }

  oneOf<const T extends string>(key: string, allowed: readonly T[]): T {
    const value = this.#object[key];
    const match = allowed.find((candidate) => candidate === value);
    return match ?? this.fail(`${this.#what} has unknown ${key} ${JSON.stringify(value)}`);
  }
}
