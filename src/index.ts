import { type Level, type Workspace, inWorkspace } from "./runtime.ts";
import { WORKSPACE } from "./workspace.ts";

/**
 * The inputs of one signature, as own properties. Each is a Uint8Array over an attached,
 * fixed-length, non-shared ArrayBuffer. The package never modifies their bytes.
 */
export interface SignOptions {
  /** The 32-byte seed of the key pair. */
  readonly seed: Uint8Array;
  /** The message, at most 1,048,575 bytes. */
  readonly message: Uint8Array;
  /**
   * 32 cryptographically random bytes, generated for this signature alone and independently of the
   * seed. The package rejects all zeros to catch an unfilled buffer, and cannot detect reused or
   * predictable bytes.
   */
  readonly randomness: Uint8Array;
  /** The ML-DSA context, at most 255 bytes. Defaults to the empty context. */
  readonly context?: Uint8Array | undefined;
}

/** One ML-DSA parameter set. The operations do not depend on `this`. */
export interface MlDsa {
  /** Length of a seed. */
  readonly seedBytes: 32;
  /** Length of the signing randomness for one signature. */
  readonly randomnessBytes: 32;
  /** Length of a raw public key. */
  readonly publicKeyBytes: number;
  /** Length of a raw signature. */
  readonly signatureBytes: number;
  /**
   * Signs a message with pure, hedged ML-DSA and returns the raw signature (FIPS 204 sigEncode).
   *
   * @throws {TypeError} If `options` lacks an own required property, inherits `context`, has an
   *   unknown property or holds a value of the wrong type, or if `randomness` is all zeros.
   * @throws {RangeError} If `seed` or `randomness` is not 32 bytes long, or if `message` or
   *   `context` is too long.
   * @throws {Error} If key expansion or signing fails.
   */
  readonly sign: (options: SignOptions) => Uint8Array<ArrayBuffer>;
  /**
   * Derives the raw public key (FIPS 204 pkEncode) from a 32-byte seed.
   *
   * @throws {TypeError} If `seed` is not a Uint8Array over an attached, fixed-length, non-shared
   *   ArrayBuffer.
   * @throws {RangeError} If `seed` is not 32 bytes long.
   */
  readonly keygen: (seed: Uint8Array) => Uint8Array<ArrayBuffer>;
  /**
   * Verifies a raw pure ML-DSA signature from hedged or deterministic signing. Returns `false` if
   * the signature is invalid or if the public key or the signature has the wrong length.
   *
   * @throws {TypeError} If an option is missing, inherited or unknown, or is not a Uint8Array over
   *   an attached, fixed-length, non-shared ArrayBuffer.
   * @throws {RangeError} If `message` or `context` is too long.
   * @throws {Error} If verification fails to run. This says nothing about the signature.
   */
  readonly verify: (options: VerifyOptions) => boolean;
}

/** The input of `verify`. Every option must be an own property. */
export interface VerifyOptions {
  /** Raw public key (FIPS 204 pkEncode). */
  readonly publicKey: Uint8Array;
  /** The signed message, at most 1,048,575 bytes. */
  readonly message: Uint8Array;
  /** Raw signature (FIPS 204 sigEncode). */
  readonly signature: Uint8Array;
  /** ML-DSA context, at most 255 bytes. Omitted and `undefined` mean the empty context. */
  readonly context?: Uint8Array | undefined;
}

// Intrinsic accessors read internal slots, so they work across realms and ignore overrides.
function accessor(target: object, key: PropertyKey): (value: unknown) => unknown {
  const get = Object.getOwnPropertyDescriptor(target, key)?.get;
  if (get === undefined) {
    throw new Error(`missing accessor ${String(key)}`);
  }
  return (value) => get.call(value);
}
const typedArray: object = Object.getPrototypeOf(Uint8Array.prototype);
const typedArrayName = accessor(typedArray, Symbol.toStringTag);
const viewBuffer = accessor(typedArray, "buffer");
const viewLength = accessor(typedArray, "byteLength");
const detached = accessor(ArrayBuffer.prototype, "detached");
const resizable = accessor(ArrayBuffer.prototype, "resizable");

/**
 * Returns the byte length of a genuine Uint8Array over attached, fixed-length, non-shared
 * ArrayBuffer storage, from any realm. Throws a TypeError for anything else.
 */
function byteLength(value: unknown, name: string): number {
  if (typedArrayName(value) !== "Uint8Array") {
    throw new TypeError(`${name} must be a Uint8Array`);
  }
  const buffer = viewBuffer(value);
  let storage: { detached: unknown; resizable: unknown };
  try {
    storage = { detached: detached(buffer), resizable: resizable(buffer) };
  } catch {
    // The ArrayBuffer accessors reject SharedArrayBuffer.
    throw new TypeError(`${name} must not use a SharedArrayBuffer`);
  }
  if (storage.detached !== false) {
    throw new TypeError(`${name} is detached`);
  }
  if (storage.resizable !== false) {
    throw new TypeError(`${name} must not use a resizable ArrayBuffer`);
  }
  const length = viewLength(value);
  if (typeof length !== "number") {
    throw new TypeError(`${name} has no byte length`);
  }
  return length;
}

/**
 * Checks the own properties of an options object without reading their values. Throws a
 * TypeError for a missing required property, an inherited `context` or an unknown enumerable key.
 */
function checkOptions(options: unknown, required: readonly string[]): void {
  if (typeof options !== "object" || options === null) {
    throw new TypeError("options must be an object");
  }
  for (const key of required) {
    if (!Object.hasOwn(options, key)) {
      throw new TypeError(`options must have an own ${key} property`);
    }
  }
  if ("context" in options && !Object.hasOwn(options, "context")) {
    throw new TypeError("options must not inherit context");
  }
  for (const key of Object.keys(options)) {
    if (key !== "context" && !required.includes(key)) {
      throw new TypeError(`unknown option ${key}`);
    }
  }
}

function checkMessageLengths(messageLength: number, contextLength: number): void {
  if (messageLength > WORKSPACE.message.capacity) {
    throw new RangeError(`message must be at most ${WORKSPACE.message.capacity} bytes long`);
  }
  if (contextLength > 255) {
    throw new RangeError("context must be at most 255 bytes long");
  }
}

/**
 * Copies the message and the pure ML-DSA domain separation prefix to their slots. Returns the C
 * arguments m, mlen, pre and prelen. The lengths are the results of `byteLength`.
 */
function writeMessage(
  { bytes, workspaceStart }: Workspace,
  message: Uint8Array,
  messageLength: number,
  context: Uint8Array,
  contextLength: number,
): readonly [m: number, mlen: number, pre: number, prelen: number] {
  const messageCopy = workspaceStart + WORKSPACE.message.offset;
  const prefix = workspaceStart + WORKSPACE["domain separation prefix"].offset;
  bytes[prefix] = 0;
  bytes[prefix + 1] = contextLength;
  bytes.set(context, prefix + 2);
  bytes.set(message, messageCopy);
  return [messageCopy, messageLength, prefix, 2 + contextLength];
}

function parameterSet<PublicKeyBytes extends number, SignatureBytes extends number>(
  level: Level,
  publicKeyBytes: PublicKeyBytes,
  signatureBytes: SignatureBytes,
): MlDsa & {
  readonly publicKeyBytes: PublicKeyBytes;
  readonly signatureBytes: SignatureBytes;
} {
  const name = `ML-DSA-${level}`;
  return {
    seedBytes: 32,
    randomnessBytes: 32,
    publicKeyBytes,
    signatureBytes,
    sign: (options) => {
      checkOptions(options, ["seed", "message", "randomness"]);
      const { seed, message, randomness, context = new Uint8Array() } = options;
      const seedLength = byteLength(seed, "seed");
      const randomnessLength = byteLength(randomness, "randomness");
      const messageLength = byteLength(message, "message");
      const contextLength = byteLength(context, "context");
      if (seedLength !== 32) {
        throw new RangeError("seed must be 32 bytes long");
      }
      if (randomnessLength !== 32) {
        throw new RangeError("randomness must be 32 bytes long");
      }
      checkMessageLengths(messageLength, contextLength);
      // Visits all 32 bytes without an early exit, so that only the aggregate decides.
      let combined = 0;
      for (let index = 0; index < 32; index++) {
        combined |= randomness[index] ?? 0;
      }
      if (combined === 0) {
        throw new TypeError("randomness must not be all zeros");
      }
      return inWorkspace(messageLength, (workspace) => {
        const { bytes, workspaceStart, call } = workspace;
        const publicKey = workspaceStart + WORKSPACE["public key"].offset;
        const secretKey = workspaceStart + WORKSPACE["expanded secret key"].offset;
        const seedCopy = workspaceStart + WORKSPACE.seed.offset;
        const randomnessCopy = workspaceStart + WORKSPACE["signing randomness"].offset;
        const signature = workspaceStart + WORKSPACE.signature.offset;
        bytes.set(seed, seedCopy);
        const expanded = call(`mldsa${level}_keypair_internal`, publicKey, secretKey, seedCopy);
        if (expanded !== 0) {
          throw new Error(`${name} key expansion failed with error ${String(expanded)}`);
        }
        bytes.set(randomness, randomnessCopy);
        const signed = call(
          `mldsa${level}_signature_internal`,
          signature,
          ...writeMessage(workspace, message, messageLength, context, contextLength),
          randomnessCopy,
          secretKey,
          0, // externalmu: the message slot holds the message, not μ.
        );
        if (signed !== 0) {
          throw new Error(`${name} signing failed with error ${String(signed)}`);
        }
        return bytes.slice(signature, signature + signatureBytes);
      });
    },
    keygen: (seed) => {
      if (byteLength(seed, "seed") !== 32) {
        throw new RangeError("seed must be 32 bytes long");
      }
      return inWorkspace(0, ({ bytes, workspaceStart, call }) => {
        const publicKey = workspaceStart + WORKSPACE["public key"].offset;
        const secretKey = workspaceStart + WORKSPACE["expanded secret key"].offset;
        const seedCopy = workspaceStart + WORKSPACE.seed.offset;
        bytes.set(seed, seedCopy);
        const result = call(`mldsa${level}_keypair_internal`, publicKey, secretKey, seedCopy);
        if (result !== 0) {
          throw new Error(`${name} key generation failed with error ${String(result)}`);
        }
        return bytes.slice(publicKey, publicKey + publicKeyBytes);
      });
    },
    verify: (options) => {
      checkOptions(options, ["publicKey", "message", "signature"]);
      const { publicKey, message, signature, context = new Uint8Array() } = options;
      const publicKeyLength = byteLength(publicKey, "publicKey");
      const messageLength = byteLength(message, "message");
      const signatureLength = byteLength(signature, "signature");
      const contextLength = byteLength(context, "context");
      checkMessageLengths(messageLength, contextLength);
      if (publicKeyLength !== publicKeyBytes || signatureLength !== signatureBytes) {
        return false;
      }
      return inWorkspace(messageLength, (workspace) => {
        const { bytes, workspaceStart, call } = workspace;
        const publicKeyCopy = workspaceStart + WORKSPACE["public key"].offset;
        const signatureCopy = workspaceStart + WORKSPACE.signature.offset;
        bytes.set(publicKey, publicKeyCopy);
        bytes.set(signature, signatureCopy);
        const result = call(
          `mldsa${level}_verify_internal`,
          signatureCopy,
          ...writeMessage(workspace, message, messageLength, context, contextLength),
          publicKeyCopy,
          0,
        );
        const MLD_ERR_INVALID_SIGNATURE = -6;
        if (result === 0) {
          return true;
        }
        if (result === MLD_ERR_INVALID_SIGNATURE) {
          return false;
        }
        throw new Error(`${name} verification failed with error ${String(result)}`);
      });
    },
  };
}

/** ML-DSA-44. */
export const mlDsa44 = parameterSet("44", 1312, 2420);
/** ML-DSA-65. */
export const mlDsa65 = parameterSet("65", 1952, 3309);
/** ML-DSA-87. */
export const mlDsa87 = parameterSet("87", 2592, 4627);
