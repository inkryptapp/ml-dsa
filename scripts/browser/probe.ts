// Runs in every browser context after the context has statically imported the package. It runs each
// check of every parameter set and records what happened, without judging the policy.
import type { Package } from "../../test/package/load.ts";
import {
  type KnownAnswers,
  OPERATIONS,
  type Operation,
  type Outcome,
  type Probe,
} from "./model.ts";

const fromHex = (hex: string) =>
  Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));

/** Whether a result is a Uint8Array with exactly the expected bytes. */
const equal = (result: unknown, expected: Uint8Array) =>
  result instanceof Uint8Array &&
  result.length === expected.length &&
  result.every((byte, index) => byte === expected[index]);

/** A copy of nonempty `bytes` with the first byte changed. */
function changed(bytes: Uint8Array): Uint8Array {
  const copy = bytes.slice();
  copy[0] = (copy[0] ?? 0) ^ 1;
  return copy;
}

/** Runs every check. The entry module adds the violations, which arrive later. */
export function probe(installed: Package, answers: KnownAnswers): Omit<Probe, "violations"> {
  const outcomes: Outcome[] = [];
  const sizes: number[] = [];
  let compileError: unknown;
  // Records the decoded size of each binary that the package compiles, and the compilation error.
  const { Module } = WebAssembly;
  WebAssembly.Module = new Proxy(Module, {
    construct: (target, args: [BufferSource]) => {
      sizes.push(args[0].byteLength);
      try {
        return new target(...args);
      } catch (error) {
        if (error instanceof WebAssembly.CompileError) {
          compileError = error;
        }
        throw error;
      }
    },
  });
  try {
    for (const answer of answers) {
      // Destructured, because the operations must not depend on `this`.
      const { keygen, sign, verify, seedBytes, randomnessBytes, publicKeyBytes, signatureBytes } =
        installed[answer.exportName];
      const seed = fromHex(answer.seed);
      const message = fromHex(answer.message);
      const context = fromHex(answer.context);
      const randomness = fromHex(answer.randomness);
      const publicKey = fromHex(answer.publicKey);
      const signature = fromHex(answer.signature);
      const verifies = (options: Partial<Parameters<typeof verify>[0]>) =>
        verify({ publicKey, message, context, signature, ...options });

      const checks: Readonly<Record<Operation, () => boolean>> = {
        lengths: () =>
          seedBytes === seed.length &&
          randomnessBytes === randomness.length &&
          publicKeyBytes === publicKey.length &&
          signatureBytes === signature.length,
        "short seed": () => {
          try {
            keygen(seed.subarray(1));
          } catch (error) {
            if (error instanceof RangeError) {
              return true;
            }
            throw error;
          }
          return false;
        },
        "short signature": () => verifies({ signature: signature.subarray(1) }) === false,
        keygen: () => equal(keygen(seed), publicKey),
        sign: () => equal(sign({ seed, message, context, randomness }), signature),
        verify: () => verifies({}) === true,
        "invalid signature": () => verifies({ signature: changed(signature) }) === false,
        "changed context": () => verifies({ context: changed(context) }) === false,
      };
      for (const operation of OPERATIONS) {
        const base = { set: answer.set, operation };
        compileError = undefined;
        try {
          outcomes.push({ ...base, result: checks[operation]() ? "expected" : "unexpected" });
        } catch (error) {
          const { name, message: text } =
            error instanceof Error ? error : { name: typeof error, message: String(error) };
          // An operation that never reached WebAssembly.Module captured no compilation error.
          const compilation = compileError !== undefined && error === compileError;
          outcomes.push({ ...base, result: "threw", name, message: text, compilation });
        }
      }
    }
  } finally {
    WebAssembly.Module = Module;
  }
  return { secure: isSecureContext, wasmBytes: sizes[0] ?? null, outcomes };
}
