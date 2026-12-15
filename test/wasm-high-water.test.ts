import { beforeAll, describe, expect, test } from "vitest";

import { WORKSPACE_SLOTS } from "../scripts/wasm/module.ts";
import { STACK_BOUNDS } from "../scripts/wasm/stack.ts";
import { mldsaWasmBase64 } from "../src/generated/mldsa-wasm.ts";
import { loadPinnedInventory } from "./inventory/inventory.ts";
import type { ParameterSet } from "./inventory/model.ts";

// Runtime cross-check of the stack audit in docs/wasm-build.md. It calls the committed module's
// nine entry points directly with the pinned Wycheproof cases and records how far down each
// call wrote into the linear stack. A written byte shows only that the stack reached it. The
// worst-case bound comes from the static analysis in scripts/wasm/stack.ts.

const SETS = {
  "ML-DSA-44": { prefix: "mldsa44", publicKeyBytes: 1312, signatureBytes: 2420 },
  "ML-DSA-65": { prefix: "mldsa65", publicKeyBytes: 1952, signatureBytes: 3309 },
  "ML-DSA-87": { prefix: "mldsa87", publicKeyBytes: 2592, signatureBytes: 4627 },
} as const;

const MLD_ERR_INVALID_SIGNATURE = -6;
/** Wycheproof states how many candidates the signing loop tries for these cases. */
const ITERATIONS = /^signature that takes (\d+) iteration\(s\)$/;
const FILL = 0xa5;

interface Counts {
  /** Signing calls, each after a key generation call with the case's seed. */
  signed: number;
  /** Signing calls whose case states that the signing loop rejects at least one candidate. */
  retried: number;
  /** The most candidates a signed case states. */
  mostIterations: number;
  accepted: number;
  rejected: number;
  /** Cases the package answers before it enters C: a wrong length or an oversized context. */
  notEntered: number;
}

const NO_CALLS: Counts = {
  signed: 0,
  retried: 0,
  mostIterations: 0,
  accepted: 0,
  rejected: 0,
  notEntered: 0,
};

interface Measurement {
  /** Largest distance from `__stack_high` down to the lowest byte a call changed, per export. */
  readonly highWater: Record<string, number>;
  /** Most nonzero bytes a call left in a stack that was zero before it, per export. */
  readonly residue: Record<string, number>;
  readonly counts: Record<ParameterSet, Counts>;
}

function measure(): Measurement {
  const { exports } = new WebAssembly.Instance(
    new WebAssembly.Module(Buffer.from(mldsaWasmBase64, "base64")),
    {},
  );
  const { memory } = exports;
  if (!(memory instanceof WebAssembly.Memory)) {
    throw new Error("memory export is not a memory");
  }
  const global = (name: string): number => {
    const exported = exports[name];
    const value: unknown = exported instanceof WebAssembly.Global ? exported.value : undefined;
    if (typeof value !== "number") {
      throw new Error(`${name} export is not a numeric global`);
    }
    return value;
  };
  const bytes = new Uint8Array(memory.buffer);
  const stackLow = global("__stack_low");
  const stackHigh = global("__stack_high");
  const workspace = Math.ceil(global("__heap_base") / 16) * 16;
  const slot = (name: string): number => {
    const found = WORKSPACE_SLOTS.find((candidate) => candidate.name === name);
    if (found === undefined) {
      throw new Error(`no workspace slot named ${name}`);
    }
    return workspace + found.offset;
  };
  const seedAt = slot("seed");
  const randomnessAt = slot("signing randomness");
  const publicKeyAt = slot("public key");
  const secretKeyAt = slot("expanded secret key");
  const signatureAt = slot("signature");
  const prefixAt = slot("domain separation prefix");
  const messageAt = slot("message");

  const highWater: Record<string, number> = {};
  const residue: Record<string, number> = {};
  /**
   * Calls one export twice with the same arguments. The first call starts from a zeroed stack,
   * and every nonzero byte it leaves is residue. The second starts from a stack filled with a
   * pattern, and the lowest changed byte is the high-water mark. Nothing clears the stack
   * between a return and its scan. Both calls start from the same workspace bytes and must
   * return the same value and write the same key and signature bytes, so the checks on the
   * second call's results hold for the first.
   */
  const call = (name: string, ...args: number[]): unknown => {
    const fn = exports[name];
    if (typeof fn !== "function") {
      throw new Error(`${name} export is not a function`);
    }
    const before = bytes.slice(seedAt, prefixAt);
    bytes.fill(0, stackLow, stackHigh);
    const zeroedResult: unknown = fn(...args);
    const zeroedOutputs = Buffer.from(bytes.subarray(publicKeyAt, prefixAt));
    bytes.set(before, seedAt);
    let nonzero = 0;
    for (let at = stackLow; at < stackHigh; at++) {
      nonzero += bytes[at] === 0 ? 0 : 1;
    }
    residue[name] = Math.max(residue[name] ?? 0, nonzero);

    bytes.fill(FILL, stackLow, stackHigh);
    const result: unknown = fn(...args);
    let lowest = stackLow;
    while (lowest < stackHigh && bytes[lowest] === FILL) {
      lowest++;
    }
    highWater[name] = Math.max(highWater[name] ?? 0, stackHigh - lowest);
    if (result !== zeroedResult || !zeroedOutputs.equals(bytes.subarray(publicKeyAt, prefixAt))) {
      throw new Error(`${name}: result depends on the stack contents before the call`);
    }
    return result;
  };

  /** Writes the message and its pure ML-DSA prefix, or μ alone, and returns the arguments. */
  const input = (
    message: Uint8Array | undefined,
    context: Uint8Array | undefined,
    mu: Uint8Array | undefined,
  ): { messageBytes: number; prefixBytes: number; externalMu: number } => {
    if (message === undefined) {
      if (mu?.length !== 64) {
        throw new Error("case has neither a message nor a 64-byte mu");
      }
      bytes.set(mu, messageAt);
      return { messageBytes: mu.length, prefixBytes: 0, externalMu: 1 };
    }
    const contextBytes = context ?? new Uint8Array();
    bytes.set([0, contextBytes.length], prefixAt);
    bytes.set(contextBytes, prefixAt + 2);
    bytes.set(message, messageAt);
    return { messageBytes: message.length, prefixBytes: 2 + contextBytes.length, externalMu: 0 };
  };

  const counts: Record<ParameterSet, Counts> = {
    "ML-DSA-44": { ...NO_CALLS },
    "ML-DSA-65": { ...NO_CALLS },
    "ML-DSA-87": { ...NO_CALLS },
  };
  for (const vector of loadPinnedInventory().applicable) {
    if (vector.kind !== "wycheproof-sign-seed" && vector.kind !== "wycheproof-verify") {
      continue;
    }
    const where = `${vector.location.file} tcId ${vector.location.caseId}`;
    const { prefix, publicKeyBytes, signatureBytes } = SETS[vector.location.parameterSet];
    const count = counts[vector.location.parameterSet];
    const longContext = (vector.ctx?.length ?? 0) > 255;

    if (vector.kind === "wycheproof-sign-seed") {
      if (vector.result === "invalid") {
        if (vector.privateSeed.length === 32 && !longContext) {
          throw new Error(`${where}: invalid signing case would enter C`);
        }
        count.notEntered++;
        continue;
      }
      bytes.set(vector.privateSeed, seedAt);
      // Clear the outputs, so that the bytes checked below can only come from these calls.
      bytes.fill(0, publicKeyAt, prefixAt);
      expect(call(`${prefix}_keypair_internal`, publicKeyAt, secretKeyAt, seedAt), where).toBe(0);
      expect(
        Buffer.from(bytes.subarray(publicKeyAt, publicKeyAt + publicKeyBytes)).equals(
          vector.publicKey ?? new Uint8Array(),
        ),
        `${where}: public key`,
      ).toBe(true);

      bytes.set(vector.rnd ?? new Uint8Array(32), randomnessAt);
      const { messageBytes, prefixBytes, externalMu } = input(vector.msg, vector.ctx, vector.mu);
      expect(
        call(
          `${prefix}_signature_internal`,
          signatureAt,
          messageAt,
          messageBytes,
          prefixAt,
          prefixBytes,
          randomnessAt,
          secretKeyAt,
          externalMu,
        ),
        where,
      ).toBe(0);
      expect(
        Buffer.from(bytes.subarray(signatureAt, signatureAt + signatureBytes)).equals(vector.sig),
        `${where}: signature`,
      ).toBe(true);
      count.signed++;
      const iterations = Number(ITERATIONS.exec(vector.comment)?.[1] ?? 0);
      count.retried += iterations > 1 ? 1 : 0;
      count.mostIterations = Math.max(count.mostIterations, iterations);
      continue;
    }

    if (
      vector.publicKey.length !== publicKeyBytes ||
      vector.sig.length !== signatureBytes ||
      longContext
    ) {
      expect(vector.result, where).toBe("invalid");
      count.notEntered++;
      continue;
    }
    bytes.set(vector.publicKey, publicKeyAt);
    bytes.set(vector.sig, signatureAt);
    const { messageBytes, prefixBytes, externalMu } = input(vector.msg, vector.ctx, undefined);
    expect(
      call(
        `${prefix}_verify_internal`,
        signatureAt,
        messageAt,
        messageBytes,
        prefixAt,
        prefixBytes,
        publicKeyAt,
        externalMu,
      ),
      where,
    ).toBe(vector.result === "valid" ? 0 : MLD_ERR_INVALID_SIGNATURE);
    count[vector.result === "valid" ? "accepted" : "rejected"]++;
  }
  return { highWater, residue, counts };
}

describe("linear stack use of the committed module", () => {
  let measured: Measurement;
  beforeAll(() => {
    measured = measure();
  }, 120_000);

  test("is measured across signing retries and accepted and rejected verification", () => {
    expect(measured.counts).toEqual({
      "ML-DSA-44": {
        signed: 82,
        retried: 33,
        mostIterations: 39,
        accepted: 77,
        rejected: 91,
        notEntered: 16,
      },
      "ML-DSA-65": {
        signed: 101,
        retried: 37,
        mostIterations: 44,
        accepted: 79,
        rejected: 119,
        notEntered: 16,
      },
      "ML-DSA-87": {
        signed: 92,
        retried: 28,
        mostIterations: 31,
        accepted: 71,
        rejected: 158,
        notEntered: 16,
      },
    });
  });

  // Only a mark above the bound disproves it. A lower mark and a nonzero residue, which upstream
  // permits, are reported for the audit to investigate.
  test.each(Object.entries(STACK_BOUNDS))("stays within the static bound of %s", (entry, bound) => {
    const highWater = measured.highWater[entry] ?? 0;
    const residue = measured.residue[entry] ?? 0;
    if (highWater !== bound) {
      console.warn(`${entry}: high-water mark is ${highWater} bytes, static bound is ${bound}`);
    }
    if (residue > 0) {
      console.warn(`${entry}: a call left ${residue} nonzero bytes in the stack`);
    }

    expect(highWater).toBeGreaterThan(0);
    expect(highWater).toBeLessThanOrEqual(bound);
  });
});
