import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";

import { describe, expect, test } from "vitest";

import { loadPinnedInventory } from "../inventory/inventory.ts";
import { PARAMETER_SETS } from "../inventory/model.ts";
import { EXPORT_NAMES, freshPackage } from "./load.ts";
import { intercept } from "./private.ts";

const installed = await freshPackage();

const publicCases = loadPinnedInventory().applicable.filter(
  ({ boundary }) => boundary === "public",
);

/** The bytes 0, 1, … 250, 0, 1, … of the given length. */
function counting(length: number): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => index % 251);
}

/** 32 bytes of which only the one at `index` is nonzero. */
function singleNonzero(index: number): Uint8Array {
  const bytes = new Uint8Array(32);
  bytes[index] = 1;
  return bytes;
}

const PLAIN = {
  seed: counting(32),
  message: counting(3),
  context: counting(4),
  randomness: counting(64).subarray(32),
};

/**
 * Inputs that no pinned vector covers, with the SHA-256 of their signatures. OpenSSL 4.1.0
 * produced the signatures, and it reproduces the pinned ACVP signatures checked below:
 *
 *     openssl genpkey -algorithm <set> -pkeyopt hexseed:<seed> -out key.pem
 *     openssl pkeyutl -sign -rawin -inkey key.pem -in message \
 *       -pkeyopt hexcontext-string:<context> -pkeyopt hextest-entropy:<randomness>
 */
const OPENSSL = {
  plain: {
    options: PLAIN,
    "ML-DSA-44": "cb5a4c7c2390865552acb24d4d99c2e368cccb08920d7a105dc90eb00026caae",
    "ML-DSA-65": "203847322da2e8027b5038fe49409139a72151dbae723c7c12aac6e23c4e58c7",
    "ML-DSA-87": "5694fdcd61edcc54f999da6ecd1fc24f033178e0b869669d39fc982ec8828819",
  },
  "an empty message with a 255-byte context": {
    options: { ...PLAIN, message: counting(0), context: counting(255) },
    "ML-DSA-44": "c62236c627673f718804d930e354a173473616b42af92c24ec9f58ab3e9532b8",
    "ML-DSA-65": "b553abdf13d75c55d0b0d1cd9bad1ddfb9fc10f4281676fc3d90643a93121b86",
    "ML-DSA-87": "2c48819b88825d984c7b9f6e0002d71856735805fb7f4166477514f1295b96aa",
  },
  "a maximum message with a 255-byte context": {
    options: { ...PLAIN, message: counting(1_048_575), context: counting(255) },
    "ML-DSA-44": "6351d1531e2633f1f7d3ef0b70352b534e00c23b3f6fea6afffaed8cfc4b1a39",
    "ML-DSA-65": "107dc5bdb1d5cd66769b95de4a15f6aaba09112fd8cd32ab11e2c7123d8f0806",
    "ML-DSA-87": "128807149c4769c0e211cdabbcc66f9ac8aa049ba7ee2e8048b75a49509dc96b",
  },
  "an all-zero seed": {
    options: { ...PLAIN, seed: new Uint8Array(32) },
    "ML-DSA-44": "341e58083d08424271a08eedaef8d7552327858038cbf24af48718fffa0ba66f",
    "ML-DSA-65": "4981c1ad6d4084e1a9fd59426737ca547604ff04b08dfb78d337df1c57a075b6",
    "ML-DSA-87": "3c32cda7bac1f0be4de3987ebed84970431f58ae7c8aa9631e954ec75af4f24e",
  },
  "randomness with only its first byte nonzero": {
    options: { ...PLAIN, randomness: singleNonzero(0) },
    "ML-DSA-44": "0acf3b1f8b0fad31420ef5d2b6879942e7abad943a351000b35390d72cf25720",
    "ML-DSA-65": "8de324a8ddf435d9fb75af8bd223ab081b20499cee067fba2f828c34bdc953c9",
    "ML-DSA-87": "85fff425a17565f6e8155f20866f8e39852dee4a1e31efe6dce7df2e06d62e4a",
  },
  "randomness with only its last byte nonzero": {
    options: { ...PLAIN, randomness: singleNonzero(31) },
    "ML-DSA-44": "f0f4f44953c9efdd97777eb7b7c408c112caf7984a27767669c8beab3eae3afd",
    "ML-DSA-65": "aa89cce8f2b8b59e2ced0946722c5ee9121cde668d423a3472e0fc774dc97b36",
    "ML-DSA-87": "7909ee62972c0ed0c9b03ac689c45b990ea2f6f713dc8bf9485761f39d0b7477",
  },
} as const;

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

describe.for(PARAMETER_SETS)("%s sign", (name) => {
  const { sign, signatureBytes } = installed[EXPORT_NAMES[name]];
  const cases = publicCases.filter(({ location }) => location.parameterSet === name);

  test("reproduces the pinned ACVP signatures of seed, message, context and randomness", () => {
    let signed = 0;
    for (const { location, ...vector } of cases) {
      if (
        vector.kind !== "acvp-siggen" ||
        vector.key.format !== "seed" ||
        vector.input.signatureInterface !== "external" ||
        vector.rnd === undefined
      ) {
        continue;
      }
      const { message, context } = vector.input;
      const signature = sign({ seed: vector.key.seed, message, context, randomness: vector.rnd });
      expect(signature, `tcId ${location.caseId}`).toEqual(new Uint8Array(vector.signature));
      signed += 1;
    }
    expect(signed).toBe(15);
  });

  test("treats an omitted, undefined and empty context alike", () => {
    const [vector, ...others] = cases.flatMap((candidate) =>
      candidate.kind === "wycheproof-sign-seed" && candidate.result === "valid" ? [candidate] : [],
    );
    if (vector?.msg === undefined || vector.rnd === undefined) {
      throw new Error(`no Wycheproof case with supplied randomness for ${name}`);
    }
    expect(others).toEqual([]);
    expect(vector.ctx).toBeUndefined();
    const options = { seed: vector.privateSeed, message: vector.msg, randomness: vector.rnd };
    const expected = new Uint8Array(vector.sig);

    expect(sign(options)).toEqual(expected);
    expect(sign({ ...options, context: undefined })).toEqual(expected);
    expect(sign({ ...options, context: new Uint8Array() })).toEqual(expected);
  });

  test.for(Object.entries(OPENSSL))("reproduces the OpenSSL signature: %s", ([, known]) => {
    expect(sha256(sign(known.options))).toBe(known[name]);
  });

  test("accepts overlapping views at an offset and leaves every input byte unchanged", () => {
    const storage = new Uint8Array(96).fill(0xff);
    storage.set(counting(64), 16);
    const before = storage.slice();

    const signature = sign({
      seed: storage.subarray(16, 48),
      message: storage.subarray(16, 19),
      context: storage.subarray(16, 20),
      randomness: storage.subarray(48, 80),
    });

    expect(sha256(signature)).toBe(OPENSSL.plain[name]);
    expect(storage).toEqual(before);
  });

  test("accepts Node.js Buffers and Uint8Arrays from another realm", () => {
    const foreign = (bytes: Uint8Array): unknown =>
      runInNewContext(`Uint8Array.of(${bytes.join()})`);
    const { seed, message, context, randomness } = PLAIN;

    expect(
      sha256(
        sign({
          seed: Buffer.from(seed),
          message: Buffer.from(message),
          context: Buffer.from(context),
          randomness: Buffer.from(randomness),
        }),
      ),
    ).toBe(OPENSSL.plain[name]);
    // Reflect.apply passes the foreign views without a type assertion.
    const signature = Reflect.apply(sign, undefined, [
      {
        seed: foreign(seed),
        message: foreign(message),
        context: foreign(context),
        randomness: foreign(randomness),
      },
    ]);
    expect(sha256(signature)).toBe(OPENSSL.plain[name]);
  });

  test("accepts options without a prototype and reads each value once", () => {
    const reads: string[] = [];
    const options = Object.create(null);
    for (const [key, value] of Object.entries(PLAIN)) {
      Object.defineProperty(options, key, {
        enumerable: true,
        get: () => {
          reads.push(key);
          return value;
        },
      });
    }

    expect(sha256(sign(options))).toBe(OPENSSL.plain[name]);
    expect(reads.sort()).toEqual(["context", "message", "randomness", "seed"]);
  });

  test("returns a fresh, independent Uint8Array over its own ArrayBuffer each time", () => {
    const first = sign(PLAIN);
    const second = sign(PLAIN);

    expect(Object.getPrototypeOf(first)).toBe(Uint8Array.prototype);
    expect(first.buffer).toBeInstanceOf(ArrayBuffer);
    expect(first.buffer).not.toBe(second.buffer);
    expect([first.byteOffset, first.buffer.byteLength]).toEqual([0, signatureBytes]);
    first.fill(0xff);
    expect(sha256(second)).toBe(OPENSSL.plain[name]);
    expect(sha256(sign(PLAIN))).toBe(OPENSSL.plain[name]);
  });

  test("signs a short message after a maximum one in the same fixed memory", async () => {
    const { instances } = intercept();
    const exports = await freshPackage();
    const fresh = exports[EXPORT_NAMES[name]];
    const maximum = OPENSSL["a maximum message with a 255-byte context"];

    expect(sha256(fresh.sign(maximum.options))).toBe(maximum[name]);
    const capacity = instances[0]?.memory.length;
    expect(sha256(fresh.sign(PLAIN))).toBe(OPENSSL.plain[name]);

    expect(instances).toHaveLength(1);
    // Growing the memory would detach the view taken at instantiation and empty it.
    expect(capacity).toBeGreaterThan(1_048_575);
    expect(instances[0]?.memory.length).toBe(capacity);
  });
});
