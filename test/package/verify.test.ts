import { runInNewContext } from "node:vm";

import { describe, expect, test } from "vitest";

import { loadPinnedInventory } from "../inventory/inventory.ts";
import { PARAMETER_SETS } from "../inventory/model.ts";
import { EXPORT_NAMES, freshPackage } from "./load.ts";
import { sameBytes, thrownBy } from "./private.ts";
import { flipped, signedMessage } from "./verify-cases.ts";

const installed = await freshPackage();
const { applicable } = loadPinnedInventory();

describe.for(PARAMETER_SETS)("%s verify", (name) => {
  const { verify } = installed[EXPORT_NAMES[name]];

  test("gives the pinned ACVP results for pure signatures", () => {
    const results: boolean[] = [];
    for (const vector of applicable) {
      if (
        vector.kind === "acvp-sigver" &&
        vector.input.signatureInterface === "external" &&
        vector.location.parameterSet === name
      ) {
        const { publicKey, signature, input, testPassed, location } = vector;
        const { message, context } = input;
        expect(verify({ publicKey, message, signature, context }), `tcId ${location.caseId}`).toBe(
          testPassed,
        );
        results.push(testPassed);
      }
    }

    expect(results.filter(Boolean)).toHaveLength(3);
    expect(results).toHaveLength(15);
  });

  test.for([
    ["deterministic", true],
    ["hedged", false],
  ] as const)("accepts a pinned %s signature", ([, deterministic]) => {
    const vector = applicable.find(
      (candidate) =>
        candidate.kind === "acvp-siggen" &&
        candidate.input.signatureInterface === "external" &&
        candidate.deterministic === deterministic &&
        candidate.location.parameterSet === name,
    );
    if (vector?.kind !== "acvp-siggen" || vector.input.signatureInterface !== "external") {
      throw new Error("no ACVP sigGen case");
    }
    const { publicKey, signature, input } = vector;

    expect(verify({ publicKey, message: input.message, signature, context: input.context })).toBe(
      true,
    );
  });

  test("rejects a signature after any input changes", () => {
    const options = signedMessage(name);
    expect(verify(options)).toBe(true);

    for (const [key, bytes] of Object.entries(options)) {
      for (const index of [0, bytes.length - 1]) {
        const changed = { ...options, [key]: flipped(bytes, index) };
        expect(verify(changed), `${key} byte ${index}`).toBe(false);
      }
    }
    const { message, context } = options;
    expect(verify({ ...options, message: message.subarray(1) })).toBe(false);
    expect(verify({ ...options, context: context.subarray(1) })).toBe(false);
    expect(verify({ ...options, context: undefined })).toBe(false);
  });

  test("treats an omitted, undefined and empty context alike", () => {
    const vector = applicable.find(
      (candidate) =>
        candidate.kind === "wycheproof-verify" &&
        candidate.comment === "baseline" &&
        candidate.location.parameterSet === name,
    );
    if (vector?.kind !== "wycheproof-verify" || vector.msg === undefined) {
      throw new Error("no Wycheproof baseline case");
    }
    const options = { publicKey: vector.publicKey, message: vector.msg, signature: vector.sig };

    expect(verify(options)).toBe(true);
    expect(verify({ ...options, context: undefined })).toBe(true);
    expect(verify({ ...options, context: new Uint8Array() })).toBe(true);
    expect(verify({ ...options, context: new Uint8Array(1) })).toBe(false);
  });
});

describe.for(PARAMETER_SETS)("%s verify options", (name) => {
  const { verify } = installed[EXPORT_NAMES[name]];
  // Reflect.apply passes options of the wrong type without a type assertion.
  const verifyUnknown = (options: unknown): unknown => Reflect.apply(verify, undefined, [options]);

  test("accepts any prototype and ignores inherited and non-enumerable unknown properties", () => {
    const options = signedMessage(name);

    expect(verifyUnknown(Object.assign(Object.create(null), options))).toBe(true);
    expect(verifyUnknown(Object.assign(Object.create({ contexts: 1 }), options))).toBe(true);
    expect(verifyUnknown(Object.defineProperty({ ...options }, "contexts", { value: 1 }))).toBe(
      true,
    );
    expect(verifyUnknown({ ...options, [Symbol("context")]: 1 })).toBe(true);
  });

  test("throws TypeError for anything but an options object", () => {
    for (const options of [undefined, null, "options", 1, signedMessage(name).message]) {
      expect(() => verifyUnknown(options)).toThrow(TypeError);
    }
  });

  test("throws TypeError for a missing or inherited required property", () => {
    const options = signedMessage(name);
    for (const key of ["publicKey", "message", "signature"] as const) {
      const { [key]: value, ...others } = options;

      expect(() => verifyUnknown(others), key).toThrow(TypeError);
      expect(
        () => verifyUnknown(Object.assign(Object.create({ [key]: value }), others)),
        key,
      ).toThrow(TypeError);
    }
  });

  test("throws TypeError for an inherited context and for unknown enumerable keys", () => {
    const { context, ...required } = signedMessage(name);

    for (const inherited of [context, undefined]) {
      expect(() =>
        verifyUnknown(Object.assign(Object.create({ context: inherited }), required)),
      ).toThrow(TypeError);
    }
    for (const misspelled of ["ctx", "Context", "contexts"]) {
      expect(() => verifyUnknown({ ...required, [misspelled]: context }), misspelled).toThrow(
        TypeError,
      );
    }
  });

  test("reads each option once and propagates getter exceptions unchanged", () => {
    const reads: string[] = [];
    const options = signedMessage(name);
    const observed = {};
    for (const [key, value] of Object.entries(options)) {
      Object.defineProperty(observed, key, {
        enumerable: true,
        get: () => {
          reads.push(key);
          return value;
        },
      });
    }

    expect(verifyUnknown(observed)).toBe(true);
    expect(reads.sort()).toEqual(["context", "message", "publicKey", "signature"]);

    const failure = new Error("thrown by a getter");
    for (const key of Object.keys(options)) {
      // The other values are invalid: every getter runs before any value is validated.
      const failing = { publicKey: 0, message: 0, signature: 0, context: 0 };
      Object.defineProperty(failing, key, {
        get: () => {
          throw failure;
        },
      });
      expect(
        thrownBy(() => verifyUnknown(failing)),
        key,
      ).toBe(failure);
    }
  });
});

describe.for(PARAMETER_SETS)("%s verify inputs", (name) => {
  const { verify } = installed[EXPORT_NAMES[name]];

  test("uses only the bytes of each view and leaves the caller's bytes unchanged", () => {
    const { publicKey, message, context, signature } = signedMessage(name);
    const storage = new Uint8Array(16_384).fill(0xa5);
    let end = 0;
    const place = (bytes: Uint8Array): Uint8Array => {
      const start = end + 3;
      end = start + bytes.length;
      storage.set(bytes, start);
      return storage.subarray(start, end);
    };
    const options = {
      publicKey: place(publicKey),
      message: place(message),
      context: place(context),
      signature: place(signature),
    };
    const before = storage.slice();

    expect(verify(options)).toBe(true);
    expect(sameBytes(storage, before)).toBe(true);
    expect(verify({ ...options, message: options.context })).toBe(false);
    expect(sameBytes(storage, before)).toBe(true);
  });

  test("accepts overlapping views", () => {
    for (const vector of applicable) {
      if (
        vector.kind !== "acvp-siggen" ||
        vector.input.signatureInterface !== "external" ||
        vector.input.message.length !== 1 ||
        vector.location.parameterSet !== name
      ) {
        continue;
      }
      // Use the byte of the public key that equals the one-byte message.
      const { publicKey, signature, input } = vector;
      const index = publicKey.indexOf(input.message[0] ?? -1);
      const message = publicKey.subarray(index, index + 1);
      expect(message).toEqual(input.message);

      expect(verify({ publicKey, message, signature, context: input.context })).toBe(true);
    }
    // Two for each of the six cases.
    expect.assertions(12);
  });

  test("accepts a Node.js Buffer and a Uint8Array from another realm", () => {
    const options = signedMessage(name);
    const buffers = Object.entries(options).map(([key, bytes]) => [key, Buffer.from(bytes)]);
    const foreign = Object.entries(options).map(([key, bytes]) => {
      const view: unknown = runInNewContext(`new Uint8Array(${bytes.length})`);
      if (!ArrayBuffer.isView(view) || view instanceof Uint8Array) {
        throw new Error("expected a Uint8Array from another realm");
      }
      new Uint8Array(view.buffer).set(bytes);
      return [key, view];
    });

    // Reflect.apply passes the foreign views without a type assertion.
    expect(Reflect.apply(verify, undefined, [Object.fromEntries(buffers)])).toBe(true);
    expect(Reflect.apply(verify, undefined, [Object.fromEntries(foreign)])).toBe(true);
  });
});
