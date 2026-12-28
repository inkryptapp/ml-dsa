// Checks the prototype core against RFC 10073 and against Node's own OpenSSL.
// Run: node check.ts
import assert from "node:assert/strict";
import { createPublicKey, verify as opensslVerify, webcrypto } from "node:crypto";

import {
  compositeSuites,
  ecdsaFromDer,
  ecdsaToDer,
  generateKey,
  representative,
  sign,
  verify,
  verifyComponents,
} from "./composite.ts";
import { Demo } from "./demo.ts";
import vectors from "./vectors.json" with { type: "json" };

const decode = (text: string) => Uint8Array.from(Buffer.from(text, "base64"));
const flipped = (bytes: Uint8Array, index: number) => {
  const copy = Uint8Array.from(bytes);
  const at = index < 0 ? copy.length + index : index;
  copy[at] = (copy[at] ?? 0) ^ 1;
  return copy;
};
const none = new Uint8Array();
// Node's types do not list the "raw-public" format yet.
const nativeSubtle: {
  importKey(
    format: string,
    key: Uint8Array<ArrayBuffer>,
    algorithm: { name: string },
    extractable: boolean,
    usages: "verify"[],
  ): Promise<webcrypto.CryptoKey>;
} = webcrypto.subtle;
const message = decode(vectors.m);
const context = decode(vectors.ctx);
const curves = {
  "P-256": { oid: "06082a8648ce3d030107", ec: "prime256v1" },
  "P-384": { oid: "06052b81040022", ec: "secp384r1" },
};

// RFC 10073 Appendix D.
{
  const suite = compositeSuites["mldsa65-ecdsa-p256"];
  const input = Uint8Array.from(Buffer.from("00010203040506070809", "hex"));
  const expected = (middle: string) =>
    "436f6d706f73697465416c676f726974686d5369676e61747572657332303235" +
    "434f4d505349472d4d4c44534136352d45434453412d503235362d534841353132" +
    middle +
    "0f89ee1fcb7b0a4f7809d1267a029719004c5a5e5ec323a7c3523a20974f9a3f" +
    "202f56fadba4cd9e8d654ab9f2e96dc5c795ea176fa20ede8d854c342f903533";
  const hex = async (ctx: string) =>
    Buffer.from((await representative(suite, input, Buffer.from(ctx, "hex"))).bytes).toString(
      "hex",
    );
  assert.equal(await hex(""), expected("00"));
  assert.equal(await hex("0813061205162623"), expected("080813061205162623"));
}

for (const [suiteId, suite] of Object.entries(compositeSuites)) {
  const vector = vectors.tests.find(({ tcId }) => tcId === `id-${suite.name}`);
  assert(vector);
  const pk = decode(vector.pk);
  const sk = decode(vector.sk);
  const { publicKeyBytes, signatureBytes } = suite.mlDsa;

  // Appendix E, test 1: both published signatures, and changes that must be rejected.
  for (const [s, ctx, other] of [
    [decode(vector.s), none, context],
    [decode(vector.sWithContext), context, none],
  ] as const) {
    assert.equal(await verify(suite, pk, message, s, ctx), true);
    assert.equal(await verify(suite, pk, message, s, other), false);
    assert.equal(await verify(suite, pk, flipped(message, 0), s, ctx), false);
    const half = async (key: Uint8Array, signature: Uint8Array) =>
      (await verifyComponents(suite, key, message, signature, ctx)).components;
    assert.deepEqual(await half(pk, flipped(s, 0)), { mlDsa: false, ecdsa: true });
    assert.deepEqual(await half(pk, flipped(s, -1)), { mlDsa: true, ecdsa: false });
    assert.deepEqual(await half(flipped(pk, 0), s), { mlDsa: false, ecdsa: true });
    assert.deepEqual(await half(flipped(pk, -1), s), { mlDsa: true, ecdsa: false }); // Off curve.
    const compressed = Uint8Array.of(
      ...pk.subarray(0, publicKeyBytes),
      2 + ((pk.at(-1) ?? 0) & 1),
      ...pk.subarray(publicKeyBytes + 1, publicKeyBytes + 1 + suite.fieldBytes),
    );
    assert.deepEqual(await half(compressed, s), { mlDsa: true, ecdsa: false });
    assert.deepEqual(await half(Uint8Array.of(...pk, 0), s), { mlDsa: true, ecdsa: false });
    for (const malformed of [
      none,
      s.subarray(0, 100),
      s.subarray(0, signatureBytes),
      s.subarray(0, -1),
      Uint8Array.of(...s, 0),
    ]) {
      assert.equal(await verify(suite, pk, message, malformed, ctx), false);
    }
    assert.equal(await verify(suite, pk.subarray(0, -1), message, s, ctx), false);
    assert.equal(await verify(suite, none, message, s, ctx), false);
  }
  for (const wrong of Object.values(compositeSuites)) {
    if (wrong !== suite) {
      assert.equal(await verify(wrong, pk, message, decode(vector.s), none), false);
    }
  }

  // Appendix E, test 3: sign with the published key. Its ECPrivateKey needs a PKCS #8 wrapper.
  const ecPrivateKey = Buffer.from(sk.subarray(32));
  const algorithm = `06072a8648ce3d0201${curves[suite.curve].oid}`;
  const der = (tag: number, body: Buffer) => Buffer.concat([Buffer.of(tag, body.length), body]);
  const pkcs8 = der(
    0x30,
    Buffer.concat([
      Buffer.from("020100", "hex"),
      der(0x30, Buffer.from(algorithm, "hex")),
      der(0x04, ecPrivateKey),
    ]),
  );
  const ecdsa = await crypto.subtle.importKey(
    "pkcs8",
    pkcs8,
    { name: "ECDSA", namedCurve: suite.curve },
    false,
    ["sign"],
  );
  const signed = await sign({ suite, seed: sk.slice(0, 32), ecdsa }, message, context);
  assert.equal(await verify(suite, pk, message, signed, context), true);

  // Wiping the inputs after the call must not spoil the signature.
  {
    const input = {
      seed: sk.slice(0, 32),
      message: Uint8Array.from(message),
      context: Uint8Array.from(context),
    };
    const pending = sign({ suite, seed: input.seed, ecdsa }, input.message, input.context);
    for (const bytes of Object.values(input)) {
      bytes.fill(0);
    }
    assert.equal(await verify(suite, pk, message, await pending, context), true);
  }

  // Changing the inputs after the call must not change the answer, even for a Node.js Buffer, whose
  // `slice` shares memory.
  for (const copy of [
    (bytes: Uint8Array) => Uint8Array.from(bytes),
    (bytes: Uint8Array) => Buffer.from(bytes),
  ]) {
    const input = {
      publicKey: copy(pk),
      message: copy(message),
      signature: copy(signed),
      context: copy(context),
    };
    const pending = Demo.explain({ suiteId, ...input });
    for (const bytes of Object.values(input)) {
      bytes.fill(0);
    }
    const explained = await pending;
    assert.deepEqual(explained?.components, { mlDsa: true, ecdsa: true });
    assert.deepEqual(explained?.representative, await representative(suite, message, context));
  }

  // A new key: OpenSSL checks both halves of the signature over M′.
  const { privateKey, publicKey } = await generateKey(suite);
  assert.equal(privateKey.ecdsa.extractable, false);
  const spki = createPublicKey({
    format: "der",
    type: "spki",
    key: der(
      0x30,
      Buffer.concat([
        der(0x30, Buffer.from(algorithm, "hex")),
        der(0x03, Buffer.concat([Buffer.of(0), publicKey.subarray(publicKeyBytes)])),
      ]),
    ),
  });
  const name = `ML-DSA-${suite.name.slice(5, 7)}`;
  // Older Node.js versions have no native ML-DSA: they reject the algorithm or the key format.
  const native = await nativeSubtle
    .importKey("raw-public", publicKey.slice(0, publicKeyBytes), { name }, false, ["verify"])
    .catch((error: unknown) => {
      const unsupported =
        error instanceof TypeError ||
        (error instanceof DOMException && error.name === "NotSupportedError");
      if (!unsupported || Number(process.versions.node.split(".")[0]) >= 26) {
        throw error;
      }
      console.log(suite.name, "skipped the check of the ML-DSA part with native WebCrypto");
      return undefined;
    });
  const lengths = new Set<number>();
  for (let index = 0; index < 1500; index++) {
    const signature = await sign(privateKey, message, context);
    lengths.add(signature.length);
    const { bytes } = await representative(suite, message, context);
    const tail = signature.subarray(signatureBytes);
    assert(opensslVerify(suite.ecdsaHash.replace("-", ""), bytes, spki, tail));
    const raw = ecdsaFromDer(tail, suite.fieldBytes);
    assert(raw);
    assert.deepEqual(ecdsaToDer(raw), Uint8Array.from(tail));
    if (index === 0 && native !== undefined) {
      const label = new TextEncoder().encode(suite.label);
      const parameters = { name, context: label };
      const part = signature.slice(0, signatureBytes);
      assert(await webcrypto.subtle.verify(parameters, native, part, bytes));
    }
  }
  await assert.rejects(sign(privateKey, message, new Uint8Array(256)), RangeError);
  await assert.rejects(verify(suite, pk, message, signed, new Uint8Array(256)), RangeError);
  console.log(
    suite.name,
    "ok; signature lengths",
    Math.min(...lengths),
    "to",
    Math.max(...lengths),
  );
}

// DER that OpenSSL-style lenient parsers may accept, but that is not canonical.
const hex = (text: string) => Uint8Array.from(Buffer.from(text, "hex"));
assert.deepEqual(ecdsaFromDer(hex("3006020101020101"), 32)?.length, 64);
for (const bad of [
  "",
  "30",
  "3000",
  "3003020101",
  "300602010102010100", // Trailing byte after the sequence.
  "3007020101020101", // Length too long.
  "300702020001020101", // Leading zero that is not needed.
  "3006020181020101", // Negative.
  "30050200020101", // Empty integer.
  "308106020101020101", // Long form.
  "3106020101020101", // Not a SEQUENCE.
  "3006030101020101", // Not an INTEGER.
  "3009020101020101020101", // Third integer.
  `302602${"21"}01${"00".repeat(32)}020101`, // 33 significant bytes.
]) {
  assert.equal(ecdsaFromDer(hex(bad), 32), undefined, bad);
}
console.log("DER ok");
