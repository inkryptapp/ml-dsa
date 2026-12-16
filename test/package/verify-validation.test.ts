import { describe, expect, test } from "vitest";

import { PARAMETER_SETS } from "../inventory/model.ts";
import { WRONG_TYPE } from "./inputs.ts";
import { EXPORT_NAMES, freshPackage } from "./load.ts";
import { blockWebAssembly } from "./private.ts";
import { signedMessage } from "./verify-cases.ts";

// No test here may reach WebAssembly, so they can share one uninitialized package.
const installed = await freshPackage();

const KEYS = ["publicKey", "message", "signature", "context"] as const;

/** A view of `length` bytes whose own length properties give the `claimed` length instead. */
function forgedView(length: number, claimed: number): Uint8Array {
  return Object.defineProperties(new Uint8Array(length), {
    length: { value: claimed },
    byteLength: { value: claimed },
  });
}

describe.for(PARAMETER_SETS)("%s verify validation", (name) => {
  const { verify } = installed[EXPORT_NAMES[name]];
  /** Verifies with compilation blocked, so anything that reaches WebAssembly fails the test. */
  const verifyBlocked = (changes: Readonly<Record<string, unknown>>): unknown => {
    blockWebAssembly();
    // Reflect.apply passes options of the wrong type without a type assertion.
    return Reflect.apply(verify, undefined, [{ ...signedMessage(name), ...changes }]);
  };

  test.for(WRONG_TYPE)("throws TypeError for %s before compiling WebAssembly", ([what, make]) => {
    for (const key of KEYS) {
      if (key === "context" && what === "undefined") {
        continue;
      }
      expect(() => verifyBlocked({ [key]: make() }), key).toThrow(TypeError);
    }
  });

  test.for([
    ["a 1,048,576-byte message", { message: new Uint8Array(1_048_576) }],
    ["a 256-byte context", { context: new Uint8Array(256) }],
    ["an oversized message that claims 3 bytes", { message: forgedView(1_048_576, 3) }],
    ["an oversized context that claims 4 bytes", { context: forgedView(256, 4) }],
  ] as const)("throws RangeError for %s before compiling WebAssembly", ([, changes]) => {
    expect(() => verifyBlocked(changes)).toThrow(RangeError);
  });

  test("returns false for a wrong public key or signature length without compiling", () => {
    for (const key of ["publicKey", "signature"] as const) {
      const right = signedMessage(name)[key].length;
      for (const length of [0, right - 1, right + 1]) {
        for (const view of [new Uint8Array(length), forgedView(length, right)]) {
          expect(verifyBlocked({ [key]: view }), `${key} ${length}`).toBe(false);
        }
      }
    }
    for (const other of PARAMETER_SETS.filter((set) => set !== name)) {
      expect(verifyBlocked({ ...signedMessage(other) }), other).toBe(false);
    }
  });

  const short = new Uint8Array(1);
  const oversizedMessage = new Uint8Array(1_048_576);
  const oversizedContext = new Uint8Array(256);

  test("reports a wrong type before any wrong length", () => {
    const wrongLengths = {
      publicKey: short,
      message: oversizedMessage,
      signature: short,
      context: oversizedContext,
    };
    const shared = new Uint8Array(new SharedArrayBuffer(1));
    for (const key of KEYS) {
      for (const wrong of ["wrong", shared]) {
        expect(() => verifyBlocked({ ...wrongLengths, [key]: wrong }), key).toThrow(TypeError);
      }
    }
  });

  test.for([
    ["a short signature and a 256-byte context", { signature: short, context: oversizedContext }],
    [
      "a short public key and an oversized message",
      { publicKey: short, message: oversizedMessage },
    ],
  ] as const)("throws RangeError for %s", ([, changes]) => {
    expect(() => verifyBlocked(changes)).toThrow(RangeError);
  });

  test("returns false for a short public key and a short signature", () => {
    expect(verifyBlocked({ publicKey: short, signature: short })).toBe(false);
  });
});
