// Runs the C functions with inputs the public API does not accept: deterministic signing, expanded
// secret keys, supplied formatted messages and supplied μ. Each operation is an ordinary public
// call of the installed package whose C arguments change at the WebAssembly boundary. The module,
// the workspace with its disjoint slots and the cleanup are therefore the ones the package ships.
import type { AcvpInput, AcvpSigningKey, ParameterSet } from "../inventory/model.ts";
import { EXPORT_NAMES, freshPackage } from "../package/load.ts";
import { intercept, restore, withExports } from "../package/private.ts";

const SECRET_KEY_BYTES = {
  "ML-DSA-44": 2_560,
  "ML-DSA-65": 4_032,
  "ML-DSA-87": 4_896,
} as const satisfies Record<ParameterSet, number>;

/** Stands in for a C function during one operation. `call` runs the real one. */
type Step = (
  c: { readonly memory: Uint8Array; readonly call: (...args: number[]) => unknown },
  ...args: number[]
) => unknown;

type Suffix = "keypair" | "signature" | "verify";

export interface Internal {
  /** Returns both keys as C wrote them. */
  readonly keygen: (
    set: ParameterSet,
    seed: Uint8Array,
  ) => { readonly publicKey: Uint8Array; readonly secretKey: Uint8Array };
  /** Signs with exactly the supplied randomness. 32 zero bytes select deterministic signing. */
  readonly sign: (
    set: ParameterSet,
    options: {
      readonly key: AcvpSigningKey;
      readonly input: AcvpInput;
      readonly randomness: Uint8Array;
    },
  ) => Uint8Array;
  /** Verifies a supplied formatted message or μ. Pure inputs go through the public `verify`. */
  readonly verify: (
    set: ParameterSet,
    options: {
      readonly publicKey: Uint8Array;
      readonly input: Extract<AcvpInput, { signatureInterface: "internal" }>;
      readonly signature: Uint8Array;
    },
  ) => boolean;
}

function requireLength(name: string, bytes: Uint8Array, length: number): void {
  if (bytes.length !== length) {
    throw new Error(`${name} must be ${length} bytes long, not ${bytes.length}`);
  }
}

/** Returns what goes into the message slot and the C arguments that tell the forms apart. */
function messageArguments(input: AcvpInput): {
  message: Uint8Array;
  context: Uint8Array;
  prefixLength: (pure: number) => number;
  externalmu: 0 | 1;
} {
  if (input.signatureInterface === "external") {
    const { message, context } = input;
    return { message, context, prefixLength: (pure) => pure, externalmu: 0 };
  }
  const unprefixed = { context: new Uint8Array(), prefixLength: () => 0 };
  if (input.externalMu) {
    requireLength("μ", input.mu, 64);
    return { ...unprefixed, message: input.mu, externalmu: 1 };
  }
  return { ...unprefixed, message: input.message, externalmu: 0 };
}

/** Loads the installed package as a new module instance that only these operations use. */
export async function loadInternal(): Promise<Internal> {
  const installed = await freshPackage();
  let pending = new Map<string, Step>();

  /** Runs a public operation that must call each of the given C functions exactly once. */
  function run<T>(
    set: ParameterSet,
    steps: Readonly<Partial<Record<Suffix, Step>>>,
    operation: (parameterSet: (typeof installed)[(typeof EXPORT_NAMES)[ParameterSet]]) => T,
  ): T {
    const level = set.slice("ML-DSA-".length);
    pending = new Map(
      Object.entries(steps).map(([suffix, step]) => [`mldsa${level}_${suffix}_internal`, step]),
    );
    // The package instantiates on first use and after a trap, so every operation intercepts.
    intercept({
      exports: (real) => {
        const replacements: Record<string, WebAssembly.ExportValue> = {};
        for (const [name, call] of Object.entries(real.exports)) {
          if (typeof call === "function") {
            replacements[name] = (...args: number[]): unknown => {
              const step = pending.get(name);
              if (step === undefined) {
                throw new Error(`unexpected call of ${name}`);
              }
              pending.delete(name);
              return step({ memory: real.memory, call: (...final) => call(...final) }, ...args);
            };
          }
        }
        return withExports(real, replacements);
      },
    });
    try {
      const result = operation(installed[EXPORT_NAMES[set]]);
      if (pending.size > 0) {
        throw new Error(`the package did not call ${[...pending.keys()].join(", ")}`);
      }
      return result;
    } finally {
      restore();
    }
  }

  return {
    keygen: (set, seed) => {
      let secretKey = new Uint8Array();
      const publicKey = run(
        set,
        {
          keypair: ({ memory, call }, pk, sk, seedSlot) => {
            const result = call(pk, sk, seedSlot);
            secretKey = memory.slice(sk, sk + SECRET_KEY_BYTES[set]);
            return result;
          },
        },
        ({ keygen }) => keygen(seed),
      );
      return { publicKey, secretKey };
    },
    sign: (set, { key, input, randomness }) => {
      requireLength("randomness", randomness, 32);
      if (key.format === "expanded") {
        requireLength("expanded secret key", key.secretKey, SECRET_KEY_BYTES[set]);
      }
      const { message, context, prefixLength, externalmu } = messageArguments(input);
      return run(
        set,
        {
          keypair: ({ memory, call }, pk, sk, seed) => {
            if (key.format === "seed") {
              return call(pk, sk, seed);
            }
            memory.set(key.secretKey, sk);
            return 0;
          },
          signature: ({ memory, call }, sig, m, mlen, pre, prelen, rnd, sk) => {
            memory.set(randomness, rnd);
            return call(sig, m, mlen, pre, prefixLength(prelen), rnd, sk, externalmu);
          },
        },
        ({ sign }) =>
          sign({
            seed: key.format === "seed" ? key.seed : new Uint8Array(32),
            message,
            context,
            // Replaced above. The public `sign` rejects the zeros of deterministic signing.
            randomness: new Uint8Array(32).fill(1),
          }),
      );
    },
    verify: (set, { publicKey, input, signature }) => {
      const { message, context, prefixLength, externalmu } = messageArguments(input);
      return run(
        set,
        {
          verify: ({ call }, sig, m, mlen, pre, prelen, pk) =>
            call(sig, m, mlen, pre, prefixLength(prelen), pk, externalmu),
        },
        ({ verify }) => verify({ publicKey, message, context, signature }),
      );
    },
  };
}
