// Verification of the empty and the maximum message with a 255-byte context. No pinned vector
// covers them, so these tests sign with the C functions of the committed module, called directly,
// and compare each signature with the SHA-256 of the one OpenSSL 4.1.0 makes independently:
//
//   openssl genpkey -algorithm ML-DSA-44 -pkeyopt hexseed:$SEED -out key.pem
//   openssl pkeyutl -sign -rawin -inkey key.pem -in message.bin -pkeyopt hexcontext-string:$CONTEXT \
//     -pkeyopt hextest-entropy:$RANDOMNESS | openssl dgst -sha256
import { createHash } from "node:crypto";

import { describe, expect, test } from "vitest";

import { mldsaWasmBase64 } from "../../src/generated/mldsa-wasm.ts";
import { WORKSPACE } from "../../src/workspace.ts";
import { PARAMETER_SETS, type ParameterSet } from "../inventory/model.ts";
import { EXPORT_NAMES, freshPackage } from "./load.ts";
import { intercept, observe, prefill } from "./private.ts";
import { type SignedMessage, flipped, signedMessage } from "./verify-cases.ts";

const range = (start: number, length: number) =>
  Uint8Array.from({ length }, (_, index) => start + index);
const SEED = range(0, 32);
const RANDOMNESS = range(32, 32);
const CONTEXT = range(0, 255);
const EMPTY = new Uint8Array();
const MAXIMUM = Uint8Array.from({ length: 1_048_575 }, (_, index) => index % 251);

const SETS = {
  "ML-DSA-44": {
    prefix: "mldsa44",
    publicKeyBytes: 1312,
    signatureBytes: 2420,
    empty: "49d938395c07766df9bba67ef024eb2e9a923498ca9233df245127cfe455f8e7",
    maximum: "66c8d3ce1bddf52541d06691e06ee67a2e007a351bf168b8954641a8e1d90c35",
  },
  "ML-DSA-65": {
    prefix: "mldsa65",
    publicKeyBytes: 1952,
    signatureBytes: 3309,
    empty: "c51922f7a05faabcfa22aad1cfcf6cb8a47b378c0579f60a62754707d461b360",
    maximum: "11a52fbde3472ed122a5a0aa908d92556754ee0963bc34579d7281201f128344",
  },
  "ML-DSA-87": {
    prefix: "mldsa87",
    publicKeyBytes: 2592,
    signatureBytes: 4627,
    empty: "80e931c5f5955128c3848a1221f330a454b9ecb5c3e4cd739956e90ec12d8a71",
    maximum: "f8f346983494aae425f5f8fb919f67ce1412269181a0dcb7f22cd4d2d15bff64",
  },
} as const;

/** Signs outside the package and checks the signature against the pinned SHA-256. */
function sign(set: ParameterSet, message: Uint8Array, sha256: string): SignedMessage {
  const { prefix, publicKeyBytes, signatureBytes } = SETS[set];
  const module = new WebAssembly.Module(Buffer.from(mldsaWasmBase64, "base64"));
  const { exports, memory, messageSlot } = observe(new WebAssembly.Instance(module).exports);
  const slot = (name: keyof typeof WORKSPACE): number =>
    messageSlot - WORKSPACE.message.offset + WORKSPACE[name].offset;
  const call = (name: string, ...args: number[]): void => {
    const fn = exports[name];
    if (typeof fn !== "function" || fn(...args) !== 0) {
      throw new Error(`${name} failed`);
    }
  };
  const publicKeyAt = slot("public key");
  const secretKeyAt = slot("expanded secret key");
  const signatureAt = slot("signature");
  const prefixAt = slot("domain separation prefix");
  memory.set(SEED, slot("seed"));
  memory.set(RANDOMNESS, slot("signing randomness"));
  memory.set([0, CONTEXT.length, ...CONTEXT], prefixAt);
  memory.set(message, slot("message"));
  call(`${prefix}_keypair_internal`, publicKeyAt, secretKeyAt, slot("seed"));
  call(
    `${prefix}_signature_internal`,
    signatureAt,
    slot("message"),
    message.length,
    prefixAt,
    2 + CONTEXT.length,
    slot("signing randomness"),
    secretKeyAt,
    0,
  );
  const signature = memory.slice(signatureAt, signatureAt + signatureBytes);
  expect(createHash("sha256").update(signature).digest("hex")).toBe(sha256);
  return {
    publicKey: memory.slice(publicKeyAt, publicKeyAt + publicKeyBytes),
    message,
    context: CONTEXT,
    signature,
  };
}

describe.for(PARAMETER_SETS)("%s verify limits", (set) => {
  test("verifies the empty message with a 255-byte context", async () => {
    const options = sign(set, EMPTY, SETS[set].empty);
    const { verify } = (await freshPackage())[EXPORT_NAMES[set]];

    expect(verify(options)).toBe(true);
    expect(verify({ ...options, message: new Uint8Array(1) })).toBe(false);
    expect(verify({ ...options, context: CONTEXT.subarray(1) })).toBe(false);
  });

  test("verifies a maximum message with a 255-byte context, then a short one in the same memory", async () => {
    const maximum = sign(set, MAXIMUM, SETS[set].maximum);
    const short = signedMessage(set);
    const { instances } = intercept();
    const { verify } = (await freshPackage())[EXPORT_NAMES[set]];
    expect(verify(short)).toBe(true);
    const [instance] = instances;
    if (instance === undefined) {
      throw new Error("no instance");
    }
    const { buffer, byteLength } = instance.memory;

    const expectMaximumCleared = prefill(instance, MAXIMUM.length);
    expect(verify(maximum)).toBe(true);
    expectMaximumCleared();

    const expectShortCleared = prefill(instance, short.message.length);
    expect(verify(short)).toBe(true);
    expectShortCleared();

    const changed = flipped(MAXIMUM, MAXIMUM.length - 1);
    expect(verify({ ...maximum, message: changed })).toBe(false);
    expect(instances).toHaveLength(1);
    expect(instance.memory.buffer).toBe(buffer);
    expect(buffer.byteLength).toBe(byteLength);
  });
});
