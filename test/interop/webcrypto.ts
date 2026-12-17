// Checks of one parameter set against native WebCrypto. The Chromium test serves this module to
// a page with its types stripped, so it imports nothing at run time.
import type { ParameterSet } from "../inventory/model.ts";
import type { MlDsa } from "../../src/index.ts";

export const CHECKS = [
  "native and package public keys match",
  "package signs, native verifies",
  "native signs, package verifies",
] as const;
export type Check = (typeof CHECKS)[number];

type Bytes = Uint8Array<ArrayBuffer>;

/** The WebCrypto operations under test. TypeScript's own declarations predate ML-DSA. */
export interface NativeSubtle {
  importKey(
    format: string,
    keyData: Bytes,
    algorithm: string,
    extractable: boolean,
    usages: ("sign" | "verify")[],
  ): Promise<unknown>;
  getPublicKey?(privateKey: unknown, usages: ("sign" | "verify")[]): Promise<unknown>;
  exportKey(format: string, key: unknown): Promise<unknown>;
  sign(algorithm: NativeAlgorithm, key: unknown, data: Bytes): Promise<unknown>;
  verify(algorithm: NativeAlgorithm, key: unknown, signature: Bytes, data: Bytes): Promise<unknown>;
}

interface NativeAlgorithm {
  readonly name: string;
  readonly context?: Bytes;
}

export interface Outcome {
  readonly result: "passed" | "skipped" | "failed";
  readonly reason: string;
}

export interface CheckOptions {
  readonly set: ParameterSet;
  readonly check: Check;
  readonly mlDsa: MlDsa;
  readonly subtle: NativeSubtle;
  /** Whether missing native support fails the check instead of skipping it. */
  readonly required: boolean;
}

// The public test inputs of spec #21.
const seed = Uint8Array.from({ length: 32 }, (_, index) => index);
const message = Uint8Array.of(0x01, 0x02, 0x03);
const context = Uint8Array.of(0x00, 0xff, 0x01);
const changedContext = Uint8Array.of(0x00, 0xff, 0x00);

/** Runs one check to its outcome. Never rejects. */
export async function runCheck(options: CheckOptions): Promise<Outcome> {
  try {
    await perform(options);
    return { result: "passed", reason: "" };
  } catch (error) {
    if (error instanceof MissingCapability && !options.required) {
      return { result: "skipped", reason: error.message };
    }
    return { result: "failed", reason: String(error) };
  }
}

/** The runtime demonstrably lacks a native operation. */
class MissingCapability extends Error {
  override name = "MissingCapability";
}

function isNotSupported(error: unknown): boolean {
  return error instanceof DOMException && error.name === "NotSupportedError";
}

/**
 * Runs one native operation. Rejects with a MissingCapability only if `isMissing` holds for the
 * rejection, and with an ordinary error otherwise.
 */
async function native<T>(
  operation: string,
  call: () => Promise<T>,
  isMissing: (error: unknown) => boolean | Promise<boolean> = isNotSupported,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const reason = `${operation}: ${String(error)}`;
    throw (await isMissing(error)) ? new MissingCapability(reason) : new Error(reason);
  }
}

function importKey(
  { set, subtle }: CheckOptions,
  format: "raw-seed" | "raw-public",
  keyData: Bytes,
  usage: "sign" | "verify",
): Promise<unknown> {
  return native(
    `importKey ${format}`,
    () => subtle.importKey(format, keyData, set, usage === "verify", [usage]),
    async (error) =>
      isNotSupported(error) ||
      (error instanceof TypeError && (await isUnknownFormat(subtle, format))),
  );
}

/**
 * WebIDL rejects an unknown key format with a TypeError, as it does other bad arguments. It
 * converts the format before WebCrypto looks at the algorithm. With an algorithm that no runtime
 * has, a known format therefore gives a NotSupportedError and only an unknown one a TypeError.
 */
async function isUnknownFormat(subtle: NativeSubtle, format: string): Promise<boolean> {
  const rejection = (candidate: string): Promise<unknown> =>
    subtle.importKey(candidate, seed, "no such algorithm", false, ["sign"]).then(
      () => undefined,
      (error: unknown) => error,
    );
  return isNotSupported(await rejection("raw")) && (await rejection(format)) instanceof TypeError;
}

async function perform(options: CheckOptions): Promise<void> {
  const { set, check, mlDsa, subtle } = options;
  switch (check) {
    case "native and package public keys match": {
      const privateKey = await importKey(options, "raw-seed", seed, "sign");
      if (subtle.getPublicKey === undefined) {
        throw new MissingCapability("getPublicKey: not a method of SubtleCrypto");
      }
      const derivePublicKey = subtle.getPublicKey.bind(subtle);
      const publicKey = await native("getPublicKey", () => derivePublicKey(privateKey, ["verify"]));
      const exported = bytes(
        await native("exportKey raw-public", () => subtle.exportKey("raw-public", publicKey)),
      );
      const derived = mlDsa.keygen(seed);
      if (
        exported.length !== derived.length ||
        exported.some((byte, index) => byte !== derived[index])
      ) {
        throw new Error("the native raw public key differs from the package's");
      }
      break;
    }
    case "package signs, native verifies": {
      const randomness = crypto.getRandomValues(new Uint8Array(32));
      const signature = mlDsa.sign({ seed, message, context, randomness });
      const publicKey = await importKey(options, "raw-public", mlDsa.keygen(seed), "verify");
      const verify = (used: { context?: Bytes }) =>
        subtle.verify({ name: set, ...used }, publicKey, signature, message);
      const verdict = await native("verify", () => verify({ context }));
      // The runtime has now shown that it can verify, so the controls cannot find it missing.
      expectVerdicts(verdict, await verify({}), await verify({ context: changedContext }));
      break;
    }
    case "native signs, package verifies": {
      const privateKey = await importKey(options, "raw-seed", seed, "sign");
      const signature = bytes(
        await native("sign", () => subtle.sign({ name: set, context }, privateKey, message)),
      );
      const publicKey = mlDsa.keygen(seed);
      const verify = (used: { context?: Bytes }) =>
        mlDsa.verify({ publicKey, message, signature, ...used });
      expectVerdicts(verify({ context }), verify({}), verify({ context: changedContext }));
      break;
    }
  }
}

function bytes(value: unknown): Bytes {
  if (!(value instanceof ArrayBuffer)) {
    throw new TypeError("WebCrypto did not return an ArrayBuffer");
  }
  return new Uint8Array(value);
}

/** Requires `true` with the signed context and `false` from both controls. Names every mismatch. */
function expectVerdicts(signed: unknown, omitted: unknown, changed: unknown): void {
  const mismatches = [
    { inputs: "with the signed context", verdict: signed, expected: true },
    { inputs: "without context", verdict: omitted, expected: false },
    { inputs: "with one context bit changed", verdict: changed, expected: false },
  ].filter(({ verdict, expected }) => verdict !== expected);
  if (mismatches.length > 0) {
    throw new Error(
      mismatches
        .map(
          ({ inputs, verdict, expected }) =>
            `verification ${inputs} returned ${String(verdict)} instead of ${expected}`,
        )
        .join("; "),
    );
  }
}
