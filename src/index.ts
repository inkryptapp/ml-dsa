import { type Level, inWorkspace } from "./runtime.ts";
import { workspaceSlot } from "./workspace.ts";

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
   * Derives the raw public key (FIPS 204 pkEncode) from a 32-byte seed.
   *
   * @throws {TypeError} If `seed` is not a Uint8Array over an attached, fixed-length, non-shared
   *   ArrayBuffer.
   * @throws {RangeError} If `seed` is not 32 bytes long.
   */
  readonly keygen: (seed: Uint8Array) => Uint8Array<ArrayBuffer>;
}

const SEED = workspaceSlot("seed");
const PUBLIC_KEY = workspaceSlot("public key");
const SECRET_KEY = workspaceSlot("expanded secret key");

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
    keygen: (seed) => {
      if (byteLength(seed, "seed") !== 32) {
        throw new RangeError("seed must be 32 bytes long");
      }
      return inWorkspace(0, ({ bytes, workspaceStart, call, keypair }) => {
        const publicKey = workspaceStart + PUBLIC_KEY.offset;
        bytes.set(seed, workspaceStart + SEED.offset);
        const result = call(
          keypair[level],
          publicKey,
          workspaceStart + SECRET_KEY.offset,
          workspaceStart + SEED.offset,
        );
        if (result !== 0) {
          throw new Error(`${name} key generation failed with error ${String(result)}`);
        }
        return bytes.slice(publicKey, publicKey + publicKeyBytes);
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
