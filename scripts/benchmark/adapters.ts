// The public API of each library behind one shape. `keygen`, `sign` and `verify` are the timed
// calls, so each holds only what an application has to do itself. Nothing else here is timed.
import type { Library, ParameterSet } from "./model.ts";

type Bytes = Uint8Array<ArrayBuffer>;

export interface KeyPair<PrivateKey, PublicKey> {
  readonly privateKey: PrivateKey;
  readonly publicKey: PublicKey;
}

/** One parameter set of one library, with the key objects that the library signs and verifies with. */
export interface Adapter<PrivateKey, PublicKey> {
  /** Generates a key pair from a fresh random seed. */
  readonly keygen: () => KeyPair<PrivateKey, PublicKey> | Promise<KeyPair<PrivateKey, PublicKey>>;
  /** Signs with fresh random signing randomness. */
  readonly sign: (
    privateKey: PrivateKey,
    message: Bytes,
    context: Bytes,
  ) => Bytes | Promise<ArrayBuffer>;
  readonly verify: (
    publicKey: PublicKey,
    message: Bytes,
    signature: Bytes,
    context: Bytes,
  ) => boolean | Promise<boolean>;
  readonly fromSeed: (seed: Bytes) => Promise<KeyPair<PrivateKey, PublicKey>>;
  readonly exportPublicKey: (publicKey: PublicKey) => Promise<Bytes>;
  readonly importPublicKey: (raw: Bytes) => Promise<PublicKey>;
}

/** The private key is the retained seed, which every signature expands again. */
function mlDsa(
  module: typeof import("../../src/index.ts"),
  parameterSet: ParameterSet,
): Adapter<Bytes, Bytes> {
  const set = {
    "ML-DSA-44": module.mlDsa44,
    "ML-DSA-65": module.mlDsa65,
    "ML-DSA-87": module.mlDsa87,
  }[parameterSet];
  return {
    keygen: () => {
      const seed = crypto.getRandomValues(new Uint8Array(32));
      return { privateKey: seed, publicKey: set.keygen(seed) };
    },
    sign: (seed, message, context) =>
      set.sign({
        seed,
        message,
        randomness: crypto.getRandomValues(new Uint8Array(32)),
        context,
      }),
    verify: (publicKey, message, signature, context) =>
      set.verify({ publicKey, message, signature, context }),
    fromSeed: async (seed) => ({ privateKey: seed, publicKey: set.keygen(seed) }),
    exportPublicKey: async (publicKey) => publicKey,
    importPublicKey: async (raw) => raw,
  };
}

/** The private key is the expanded secret key. The library draws the seed and the randomness. */
function noble(
  module: typeof import("@noble/post-quantum/ml-dsa.js"),
  parameterSet: ParameterSet,
): Adapter<Uint8Array, Uint8Array> {
  const set = {
    "ML-DSA-44": module.ml_dsa44,
    "ML-DSA-65": module.ml_dsa65,
    "ML-DSA-87": module.ml_dsa87,
  }[parameterSet];
  const keygen = (seed?: Uint8Array) => {
    const { secretKey, publicKey } = set.keygen(seed);
    return { privateKey: secretKey, publicKey };
  };
  return {
    keygen: () => keygen(),
    sign: (secretKey, message, context) => set.sign(message, secretKey, { context }),
    verify: (publicKey, message, signature, context) =>
      set.verify(signature, message, publicKey, { context }),
    fromSeed: async (seed) => keygen(seed),
    exportPublicKey: async (publicKey) => Uint8Array.from(publicKey),
    importPublicKey: async (raw) => raw,
  };
}

/** The keys are key objects. The private one holds the expanded secret key. */
function mldsaWasm(
  { default: mldsa }: typeof import("mldsa-wasm"),
  name: ParameterSet,
): Adapter<CryptoKey, CryptoKey> {
  return {
    keygen: () => mldsa.generateKey(name, false, ["sign", "verify"]),
    sign: (privateKey, message, context) => mldsa.sign({ name, context }, privateKey, message),
    verify: (publicKey, message, signature, context) =>
      mldsa.verify({ name, context }, publicKey, signature, message),
    fromSeed: async (seed) => {
      const privateKey = await mldsa.importKey("raw-seed", seed, name, false, ["sign"]);
      return { privateKey, publicKey: await mldsa.getPublicKey(privateKey, ["verify"]) };
    },
    exportPublicKey: async (publicKey) =>
      new Uint8Array(await mldsa.exportKey("raw-public", publicKey)),
    importPublicKey: (raw) => mldsa.importKey("raw-public", raw, name, true, ["verify"]),
  };
}

/**
 * Imports the bundle of a library and passes one parameter set of it to `use`, whatever the types
 * of its keys are.
 */
export async function withLibrary<Result>(
  library: Library,
  url: string,
  parameterSet: ParameterSet,
  use: <PrivateKey, PublicKey>(adapter: Adapter<PrivateKey, PublicKey>) => Promise<Result>,
): Promise<Result> {
  switch (library) {
    case "ml-dsa":
      return use(mlDsa(await import(url), parameterSet));
    case "noble":
      return use(noble(await import(url), parameterSet));
    case "mldsa-wasm":
      return use(mldsaWasm(await import(url), parameterSet));
  }
}
