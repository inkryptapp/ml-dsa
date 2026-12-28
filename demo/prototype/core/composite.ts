// PROTOTYPE. Composite ML-DSA (RFC 10073) for three ECDSA combinations: ML-DSA from this package,
// ECDSA and the pre-hash from WebCrypto. No DOM access, so the module can move to the real demo.
import { type MlDsa, mlDsa44, mlDsa65, mlDsa87 } from "../../../src/index.ts";

type Bytes = Uint8Array<ArrayBuffer>;

export interface CompositeSuite {
  /** The registered name without the `id-` prefix. */
  readonly name: string;
  readonly oid: string;
  /** Signature label. Goes into M′ and is also the ML-DSA context. */
  readonly label: string;
  /** PH, the hash of the original message. */
  readonly prehash: "SHA-256" | "SHA-512";
  readonly mlDsa: MlDsa;
  readonly curve: "P-256" | "P-384";
  /** The hash inside ECDSA. It depends on the curve and can differ from `prehash`. */
  readonly ecdsaHash: "SHA-256" | "SHA-384";
  /** Length of a field element, and of r and s. */
  readonly fieldBytes: 32 | 48;
}

/** RFC 10073 Section 6. */
export const compositeSuites = {
  "mldsa44-ecdsa-p256": {
    name: "MLDSA44-ECDSA-P256-SHA256",
    oid: "1.3.6.1.5.5.7.6.40",
    label: "COMPSIG-MLDSA44-ECDSA-P256-SHA256",
    prehash: "SHA-256",
    mlDsa: mlDsa44,
    curve: "P-256",
    ecdsaHash: "SHA-256",
    fieldBytes: 32,
  },
  "mldsa65-ecdsa-p256": {
    name: "MLDSA65-ECDSA-P256-SHA512",
    oid: "1.3.6.1.5.5.7.6.45",
    label: "COMPSIG-MLDSA65-ECDSA-P256-SHA512",
    prehash: "SHA-512",
    mlDsa: mlDsa65,
    curve: "P-256",
    ecdsaHash: "SHA-256",
    fieldBytes: 32,
  },
  "mldsa87-ecdsa-p384": {
    name: "MLDSA87-ECDSA-P384-SHA512",
    oid: "1.3.6.1.5.5.7.6.49",
    label: "COMPSIG-MLDSA87-ECDSA-P384-SHA512",
    prehash: "SHA-512",
    mlDsa: mlDsa87,
    curve: "P-384",
    ecdsaHash: "SHA-384",
    fieldBytes: 48,
  },
} as const satisfies Record<string, CompositeSuite>;

/** A composite private key. ECDSA stays in a CryptoKey that JavaScript cannot export. */
export interface CompositePrivateKey {
  readonly suite: CompositeSuite;
  readonly seed: Bytes;
  readonly ecdsa: CryptoKey;
}

const ascii = (text: string): Bytes => new TextEncoder().encode(text);

function concat(...parts: readonly Uint8Array[]): Bytes {
  const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

/** DER INTEGER of an unsigned big-endian number. */
function derInteger(value: Uint8Array): Bytes {
  let start = 0;
  while (start < value.length - 1 && value[start] === 0) {
    start += 1;
  }
  const digits = value.subarray(start);
  const padding = (digits[0] ?? 0) >= 0x80 ? [0] : [];
  return Uint8Array.of(0x02, padding.length + digits.length, ...padding, ...digits);
}

/** WebCrypto returns r || s. RFC 10073 Section 4 requires a DER Ecdsa-Sig-Value. */
export function ecdsaToDer(raw: Uint8Array): Bytes {
  const half = raw.length / 2;
  const body = concat(derInteger(raw.subarray(0, half)), derInteger(raw.subarray(half)));
  // At most 2 * (2 + 49) bytes for P-384, so the length always fits the short form.
  return Uint8Array.of(0x30, body.length, ...body);
}

/** Strict inverse of `ecdsaToDer`. Returns undefined for anything that is not canonical DER. */
export function ecdsaFromDer(der: Uint8Array, fieldBytes: number): Bytes | undefined {
  if (der[0] !== 0x30 || der[1] !== der.length - 2 || der.length > 2 + 2 * (3 + fieldBytes)) {
    return undefined;
  }
  const raw = new Uint8Array(2 * fieldBytes);
  let offset = 2;
  for (const end of [fieldBytes, 2 * fieldBytes]) {
    const length = der[offset + 1] ?? 0;
    const content = der.subarray(offset + 2, offset + 2 + length);
    const first = content[0];
    if (der[offset] !== 0x02 || first === undefined || content.length !== length || first >= 0x80) {
      return undefined;
    }
    if (first === 0 && length > 1 && (content[1] ?? 0) < 0x80) {
      return undefined;
    }
    const digits = first === 0 ? content.subarray(1) : content;
    if (digits.length > fieldBytes) {
      return undefined;
    }
    raw.set(digits, end - digits.length);
    offset += 2 + length;
  }
  return offset === der.length ? raw : undefined;
}

export interface Representative {
  readonly bytes: Bytes;
  readonly parts: readonly { readonly name: string; readonly bytes: Bytes }[];
}

/** M′ = Prefix || Label || len(ctx) || ctx || PH(M). */
export async function representative(
  suite: CompositeSuite,
  message: Uint8Array<ArrayBuffer>,
  context: Uint8Array,
): Promise<Representative> {
  if (context.length > 255) {
    throw new RangeError("context must be at most 255 bytes long");
  }
  // Copied before the first await: the caller could change the array while the hash runs.
  const contextCopy = Uint8Array.from(context);
  const digest = new Uint8Array(await crypto.subtle.digest(suite.prehash, message));
  const parts = [
    { name: "Prefix", bytes: ascii("CompositeAlgorithmSignatures2025") },
    { name: "Label", bytes: ascii(suite.label) },
    { name: "Context length", bytes: Uint8Array.of(contextCopy.length) },
    { name: "Context", bytes: contextCopy },
    { name: `${suite.prehash} of the message`, bytes: digest },
  ];
  return { bytes: concat(...parts.map(({ bytes }) => bytes)), parts };
}

/** Always generates both component keys. There is no import, so no key can be used twice. */
export async function generateKey(
  suite: CompositeSuite,
): Promise<{ readonly privateKey: CompositePrivateKey; readonly publicKey: Bytes }> {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const ecdsa = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: suite.curve }, false, [
    "sign",
    "verify",
  ]);
  const point = new Uint8Array(await crypto.subtle.exportKey("raw", ecdsa.publicKey));
  return {
    privateKey: { suite, seed, ecdsa: ecdsa.privateKey },
    publicKey: concat(suite.mlDsa.keygen(seed), point),
  };
}

export async function sign(
  { suite, seed, ecdsa }: CompositePrivateKey,
  message: Uint8Array<ArrayBuffer>,
  context: Uint8Array,
): Promise<Bytes> {
  // Copied before the first await, so that the caller may wipe the seed right after the call.
  const seedCopy = Uint8Array.from(seed);
  const { bytes } = await representative(suite, message, context);
  try {
    const mlDsaSignature = suite.mlDsa.sign({
      seed: seedCopy,
      message: bytes,
      context: ascii(suite.label),
      randomness: crypto.getRandomValues(new Uint8Array(32)),
    });
    const algorithm = { name: "ECDSA", hash: suite.ecdsaHash };
    const raw = new Uint8Array(await crypto.subtle.sign(algorithm, ecdsa, bytes));
    return concat(mlDsaSignature, ecdsaToDer(raw));
  } catch {
    // Does not say which component failed (RFC 10073 Section 3.2).
    throw new Error("Signature generation error");
  }
}

/** Each component's result and the M′ they checked. For explanations: `verify` is the answer. */
export async function verifyComponents(
  suite: CompositeSuite,
  publicKey: Uint8Array,
  message: Uint8Array<ArrayBuffer>,
  signature: Uint8Array,
  context: Uint8Array,
): Promise<{
  readonly components: { readonly mlDsa: boolean; readonly ecdsa: boolean };
  readonly representative: Representative;
}> {
  const { publicKeyBytes, signatureBytes } = suite.mlDsa;
  // Copied before the first await, as in `representative`. A Node.js Buffer's `slice` does not copy.
  const mlDsaKey = Uint8Array.from(publicKey.subarray(0, publicKeyBytes));
  const pointBytes = 1 + 2 * suite.fieldBytes;
  const point =
    publicKey.length === publicKeyBytes + pointBytes
      ? Uint8Array.from(publicKey.subarray(publicKeyBytes))
      : undefined;
  const mlDsaSignature = Uint8Array.from(signature.subarray(0, signatureBytes));
  const raw = ecdsaFromDer(signature.subarray(signatureBytes), suite.fieldBytes);
  const signed = await representative(suite, message, context);
  const { bytes } = signed;
  const result = (mlDsa: boolean, ecdsa: boolean) => ({
    components: { mlDsa, ecdsa },
    representative: signed,
  });

  const mlDsa = suite.mlDsa.verify({
    publicKey: mlDsaKey,
    message: bytes,
    signature: mlDsaSignature,
    context: ascii(suite.label),
  });
  // Browsers may import compressed points, which RFC 10073 Section 4 does not allow.
  if (raw === undefined || point === undefined || point[0] !== 0x04) {
    return result(mlDsa, false);
  }
  let key: CryptoKey;
  try {
    const algorithm = { name: "ECDSA", namedCurve: suite.curve };
    key = await crypto.subtle.importKey("raw", point, algorithm, false, ["verify"]);
  } catch (error) {
    // DataError means a point that is not on the curve. Anything else is not about the signature.
    if (error instanceof DOMException && error.name === "DataError") {
      return result(mlDsa, false);
    }
    throw error;
  }
  const algorithm = { name: "ECDSA", hash: suite.ecdsaHash };
  return result(mlDsa, await crypto.subtle.verify(algorithm, key, raw, bytes));
}

/** True only if both component signatures are valid. */
export async function verify(...input: Parameters<typeof verifyComponents>): Promise<boolean> {
  const { components } = await verifyComponents(...input);
  return components.mlDsa && components.ecdsa;
}
