// PROTOTYPE. The one interface that every design variant uses, as the global `Demo`. It gives pure
// and composite ML-DSA the same shape, so that a page needs no cryptographic code.
import { type MlDsa, mlDsa44, mlDsa65, mlDsa87 } from "../../../src/index.ts";
import {
  type CompositePrivateKey,
  type CompositeSuite,
  compositeSuites,
  generateKey as generateComposite,
  sign as signComposite,
  verify as verifyComposite,
  verifyComponents,
} from "./composite.ts";
import vectors from "./vectors.json" with { type: "json" };

type Bytes = Uint8Array<ArrayBuffer>;
type Operation = "keygen" | "sign" | "verify";

/** A byte range of a key or signature, end exclusive. */
interface Part {
  readonly name: string;
  readonly start: number;
  readonly end: number;
}

interface Suite {
  readonly id: string;
  readonly mode: "pure" | "composite";
  /** Short name, such as "ML-DSA-87" or "ML-DSA-87 + ECDSA P-384". */
  readonly name: string;
  /** NIST security category of the ML-DSA parameter set. */
  readonly category: 2 | 3 | 5;
  /** When RFC 10073 Section 10.4 recommends a composite. Null for pure ML-DSA. */
  readonly recommendedFor: string | null;
  /** The registered name, OID, label and hashes. Null for pure ML-DSA. */
  readonly rfc: {
    readonly name: string;
    readonly oid: string;
    readonly label: string;
    readonly prehash: string;
    readonly curve: string;
    readonly ecdsaHash: string;
  } | null;
  readonly publicKeyBytes: number;
  readonly privateKeyBytes: number;
  /** Fixed for pure ML-DSA. For a composite the maximum, because DER integers vary in length. */
  readonly signatureBytes: number;
  readonly mlDsaPublicKeyBytes: number;
  readonly mlDsaSignatureBytes: number;
}

type Implementation =
  | { readonly mlDsa: MlDsa; readonly composite: null }
  | { readonly mlDsa: MlDsa; readonly composite: CompositeSuite };

const implementations = new Map<string, Implementation>();

function pure(id: string, name: string, category: Suite["category"], mlDsa: MlDsa): Suite {
  implementations.set(id, { mlDsa, composite: null });
  return {
    id,
    mode: "pure",
    name,
    category,
    recommendedFor: null,
    rfc: null,
    publicKeyBytes: mlDsa.publicKeyBytes,
    privateKeyBytes: 32,
    signatureBytes: mlDsa.signatureBytes,
    mlDsaPublicKeyBytes: mlDsa.publicKeyBytes,
    mlDsaSignatureBytes: mlDsa.signatureBytes,
  };
}

function composite(
  id: keyof typeof compositeSuites,
  name: string,
  category: Suite["category"],
  recommendedFor: string,
  privateKeyBytes: number,
): Suite {
  const suite: CompositeSuite = compositeSuites[id];
  const { mlDsa, fieldBytes } = suite;
  implementations.set(id, { mlDsa, composite: suite });
  return {
    id,
    mode: "composite",
    name,
    category,
    recommendedFor,
    rfc: {
      name: suite.name,
      oid: suite.oid,
      label: suite.label,
      prehash: suite.prehash,
      curve: suite.curve,
      ecdsaHash: suite.ecdsaHash,
    },
    publicKeyBytes: mlDsa.publicKeyBytes + 1 + 2 * fieldBytes,
    privateKeyBytes,
    signatureBytes: mlDsa.signatureBytes + 2 + 2 * (3 + fieldBytes),
    mlDsaPublicKeyBytes: mlDsa.publicKeyBytes,
    mlDsaSignatureBytes: mlDsa.signatureBytes,
  };
}

const suites: readonly Suite[] = [
  pure("mldsa44", "ML-DSA-44", 2, mlDsa44),
  pure("mldsa65", "ML-DSA-65", 3, mlDsa65),
  pure("mldsa87", "ML-DSA-87", 5, mlDsa87),
  composite("mldsa44-ecdsa-p256", "ML-DSA-44 + ECDSA P-256", 2, "Limited bandwidth", 83),
  composite("mldsa65-ecdsa-p256", "ML-DSA-65 + ECDSA P-256", 3, "General use", 83),
  composite("mldsa87-ecdsa-p384", "ML-DSA-87 + ECDSA P-384", 5, "NIST level 5", 96),
];

function find(suiteId: string): Suite & { readonly implementation: Implementation } {
  const suite = suites.find(({ id }) => id === suiteId);
  const implementation = implementations.get(suiteId);
  if (suite === undefined || implementation === undefined) {
    throw new RangeError(`unknown suite ${suiteId}`);
  }
  return { ...suite, implementation };
}

/** What a page holds. The private key is not reachable from it. */
interface KeyPair {
  readonly suiteId: string;
  readonly publicKey: Bytes;
  readonly publicKeyParts: readonly Part[];
}

type PrivateKey =
  | { readonly kind: "pure"; readonly seed: Bytes }
  | { readonly kind: "composite"; readonly key: CompositePrivateKey };

const privateKeys = new WeakMap<KeyPair, PrivateKey>();

function split(total: number, boundary: number): Part[] {
  const mlDsa = { name: "ML-DSA", start: 0, end: boundary };
  return total > boundary ? [mlDsa, { name: "ECDSA", start: boundary, end: total }] : [mlDsa];
}

async function generateKey(suiteId: string): Promise<KeyPair & { readonly ms: number }> {
  const { implementation, mlDsaPublicKeyBytes } = find(suiteId);
  const start = performance.now();
  let publicKey: Bytes;
  let privateKey: PrivateKey;
  if (implementation.composite === null) {
    const seed = crypto.getRandomValues(new Uint8Array(32));
    publicKey = implementation.mlDsa.keygen(seed);
    privateKey = { kind: "pure", seed };
  } else {
    const generated = await generateComposite(implementation.composite);
    publicKey = generated.publicKey;
    privateKey = { kind: "composite", key: generated.privateKey };
  }
  const ms = performance.now() - start;
  const pair = {
    suiteId,
    publicKey,
    publicKeyParts: split(publicKey.length, mlDsaPublicKeyBytes),
    ms,
  };
  privateKeys.set(pair, privateKey);
  return pair;
}

function privateKeyOf(pair: KeyPair): PrivateKey {
  const privateKey = privateKeys.get(pair);
  if (privateKey === undefined) {
    throw new TypeError("not a key pair from Demo.generateKey");
  }
  return privateKey;
}

async function signWith(pair: KeyPair, message: Bytes, context: Bytes): Promise<Bytes> {
  const privateKey = privateKeyOf(pair);
  if (privateKey.kind === "composite") {
    return signComposite(privateKey.key, message, context);
  }
  const randomness = crypto.getRandomValues(new Uint8Array(32));
  const { mlDsa } = find(pair.suiteId).implementation;
  return mlDsa.sign({ seed: privateKey.seed, message, context, randomness });
}

async function sign(pair: KeyPair, message: Bytes, context: Bytes = new Uint8Array()) {
  const start = performance.now();
  const signature = await signWith(pair, message, context);
  const ms = performance.now() - start;
  return {
    suiteId: pair.suiteId,
    signature,
    parts: split(signature.length, find(pair.suiteId).mlDsaSignatureBytes),
    ms,
  };
}

interface VerifyInput {
  readonly suiteId: string;
  readonly publicKey: Bytes;
  readonly message: Bytes;
  readonly signature: Bytes;
  readonly context?: Bytes;
}

async function check(input: VerifyInput): Promise<boolean> {
  const { suiteId, publicKey, message, signature, context = new Uint8Array() } = input;
  const { implementation } = find(suiteId);
  return implementation.composite === null
    ? implementation.mlDsa.verify({ publicKey, message, signature, context })
    : verifyComposite(implementation.composite, publicKey, message, signature, context);
}

async function verify(input: VerifyInput) {
  const start = performance.now();
  const valid = await check(input);
  return { valid, ms: performance.now() - start };
}

/** Diagnostics: what each component says, and the parts of M′. Null for pure ML-DSA. */
async function explain(input: VerifyInput) {
  const { suiteId, publicKey, message, signature, context = new Uint8Array() } = input;
  const suite = find(suiteId).implementation.composite;
  if (suite === null) {
    return null;
  }
  return verifyComponents(suite, publicKey, message, signature, context);
}

/** The 32-byte seed. The ECDSA key of a composite cannot be shown: the browser holds it. */
function revealSeed(pair: KeyPair): Bytes {
  const privateKey = privateKeyOf(pair);
  return (privateKey.kind === "pure" ? privateKey.seed : privateKey.key.seed).slice();
}

interface BenchmarkOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: {
    readonly suiteId: string;
    readonly operation: Operation;
    /** 0 to 1 for the whole suite. */
    readonly fraction: number;
    /** Milliseconds per operation in the batch that just ended. */
    readonly msPerOperation: number;
  }) => void;
}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Runs batches of real operations on the main thread and gives the page a turn between them. The
 * real demo uses a worker. About 1.5 seconds for one suite.
 */
async function benchmark(suiteId: string, { signal, onProgress }: BenchmarkOptions = {}) {
  const BATCHES = 9;
  const BATCH_MS = 45;
  const message = new Uint8Array(1024).map((_, index) => index % 251);
  const context = new Uint8Array();
  const pair = await generateKey(suiteId);
  const { signature } = await sign(pair, message, context);
  const operations: Record<Operation, () => Promise<unknown>> = {
    keygen: () => generateKey(suiteId),
    sign: () => signWith(pair, message, context),
    verify: async () => {
      if (!(await check({ suiteId, publicKey: pair.publicKey, message, signature, context }))) {
        throw new Error("a valid signature was rejected during the benchmark");
      }
    },
  };
  const measure = async (operation: Operation, index: number) => {
    const samples: number[] = [];
    // The first batch is the warm-up and does not count.
    for (let batch = 0; batch <= BATCHES; batch++) {
      signal?.throwIfAborted();
      let count = 0;
      let elapsed: number;
      const start = performance.now();
      do {
        await operations[operation]();
        count += 1;
        elapsed = performance.now() - start;
      } while (elapsed < BATCH_MS);
      if (batch > 0) {
        samples.push(elapsed / count);
      }
      onProgress?.({
        suiteId,
        operation,
        fraction: (index + (batch + 1) / (BATCHES + 1)) / 3,
        msPerOperation: elapsed / count,
      });
      await nextTask();
    }
    samples.sort((a, b) => a - b);
    const at = (rank: number) => samples[rank] ?? Number.NaN;
    const medianMs = at(4);
    return { medianMs, p25Ms: at(2), p75Ms: at(6), operationsPerSecond: 1000 / medianMs };
  };
  return {
    suiteId,
    messageBytes: message.length,
    keygen: await measure("keygen", 0),
    sign: await measure("sign", 1),
    verify: await measure("verify", 2),
  };
}

const fromBase64 = (text: string): Bytes =>
  Uint8Array.from(atob(text), (character) => character.charCodeAt(0));

/** Verifies the published RFC 10073 Appendix E signatures of the three composites. */
async function checkVectors() {
  const message = fromBase64(vectors.m);
  const contexts = { s: new Uint8Array(), sWithContext: fromBase64(vectors.ctx) };
  const results: { suiteId: string; name: string; withContext: boolean; valid: boolean }[] = [];
  for (const vector of vectors.tests) {
    const suite = suites.find(({ rfc }) => `id-${rfc?.name}` === vector.tcId);
    if (suite === undefined) {
      throw new Error(`no suite for ${vector.tcId}`);
    }
    for (const field of ["s", "sWithContext"] as const) {
      const valid = await check({
        suiteId: suite.id,
        publicKey: fromBase64(vector.pk),
        message,
        signature: fromBase64(vector[field]),
        context: contexts[field],
      });
      results.push({
        suiteId: suite.id,
        name: vector.tcId,
        withContext: field === "sWithContext",
        valid,
      });
    }
  }
  return results;
}

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

export const Demo = {
  suites,
  generateKey,
  sign,
  verify,
  explain,
  revealSeed,
  benchmark,
  checkVectors,
  utf8: (text: string): Bytes => new TextEncoder().encode(text),
  toHex,
  toBase64: (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)),
  /** A copy with one bit changed, for tamper experiments. */
  flipBit: (bytes: Uint8Array, byteIndex: number, bit = 0): Bytes => {
    const copy = Uint8Array.from(bytes);
    copy[byteIndex] = (copy[byteIndex] ?? 0) ^ (1 << bit);
    return copy;
  },
};

Object.assign(globalThis, { Demo });
