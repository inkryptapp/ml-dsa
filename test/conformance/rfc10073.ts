// The ML-DSA-87 parts of the RFC 10073 Appendix E examples for id-MLDSA87-ECDSA-P384-SHA512, as
// inputs for pure ML-DSA. Uses only web APIs, so a browser page in a secure context can load it.
import vectors from "../vectors/rfc10073/id-MLDSA87-ECDSA-P384-SHA512.json" with { type: "json" };

export interface Example {
  readonly applicationContext: Uint8Array;
  /** The composite message representative (RFC 10073 M′), the message that pure ML-DSA signs. */
  readonly representative: Uint8Array;
  /** The raw ML-DSA-87 signature. */
  readonly signature: Uint8Array;
}

const ascii = (text: string) => new TextEncoder().encode(text);
const decode = (base64: string) =>
  Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));

const [vector] = vectors.tests;
if (vector === undefined) {
  throw new Error("the RFC 10073 fixture holds no test case");
}

// RFC 10073 Section 4 puts the ML-DSA part first in each composite key and signature.
export const seed = decode(vector.sk).slice(0, 32);
export const publicKey = decode(vector.pk).slice(0, 2592);
/** The original message, which the composite scheme hashes. */
export const message = decode(vectors.m);
/** The algorithm label, also the ML-DSA context of both signatures. */
export const label = ascii("COMPSIG-MLDSA87-ECDSA-P384-SHA512");

const prefix = ascii("CompositeAlgorithmSignatures2025");
const messageHash = new Uint8Array(await crypto.subtle.digest("SHA-512", message));

function example(compositeSignature: string, applicationContext: Uint8Array): Example {
  return {
    applicationContext,
    representative: Uint8Array.of(
      ...prefix,
      ...label,
      applicationContext.length,
      ...applicationContext,
      ...messageHash,
    ),
    signature: decode(compositeSignature).slice(0, 4627),
  };
}

/** The two examples, named after the RFC fields that hold their signatures. */
export const examples = {
  s: example(vector.s, new Uint8Array()),
  sWithContext: example(vector.sWithContext, decode(vectors.ctx)),
};
