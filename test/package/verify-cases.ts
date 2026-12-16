import { loadPinnedInventory } from "../inventory/inventory.ts";
import type { ParameterSet } from "../inventory/model.ts";

export interface SignedMessage {
  readonly publicKey: Uint8Array;
  readonly message: Uint8Array;
  readonly context: Uint8Array;
  readonly signature: Uint8Array;
}

/** The valid pinned Wycheproof case of each set with an 11-byte message and a 255-byte context. */
const known = new Map<ParameterSet, SignedMessage>();
for (const vector of loadPinnedInventory().applicable) {
  if (
    vector.kind === "wycheproof-verify" &&
    vector.comment === "longest context" &&
    vector.msg !== undefined &&
    vector.ctx !== undefined
  ) {
    const { publicKey, msg, ctx, sig } = vector;
    known.set(vector.location.parameterSet, {
      publicKey,
      message: msg,
      context: ctx,
      signature: sig,
    });
  }
}

export function signedMessage(set: ParameterSet): SignedMessage {
  const found = known.get(set);
  if (found === undefined) {
    throw new Error(`no known signature for ${set}`);
  }
  return found;
}

/** Returns a copy of `bytes` with one bit changed at `index`. */
export function flipped(bytes: Uint8Array, index = 0): Uint8Array {
  return bytes.map((byte, at) => (at === index ? byte ^ 1 : byte));
}
