import { rmSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { withLibrary } from "../../scripts/benchmark/adapters.ts";
import type { Site } from "../../scripts/benchmark/bundle.ts";
import {
  LIBRARIES,
  type Library,
  PARAMETER_SETS,
  type ParameterSet,
} from "../../scripts/benchmark/model.ts";
import { examples, label, publicKey, seed } from "../conformance/rfc10073.ts";
import { testSite } from "./fixtures.ts";

let directory: string;
let site: Site;

beforeAll(async () => {
  ({ directory, site } = await testSite());
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const url = (library: Library) => pathToFileURL(site.bundles[library]).href;
const message = new TextEncoder().encode("message");
const context = new TextEncoder().encode("context");

interface Signed {
  readonly publicKey: Uint8Array<ArrayBuffer>;
  readonly signature: Uint8Array<ArrayBuffer>;
}

const verifyWith = (
  library: Library,
  parameterSet: ParameterSet,
  { publicKey: raw, signature }: Signed,
  signedMessage: Uint8Array<ArrayBuffer>,
  signedContext: Uint8Array<ArrayBuffer>,
) =>
  withLibrary(library, url(library), parameterSet, async (adapter) =>
    adapter.verify(await adapter.importPublicKey(raw), signedMessage, signature, signedContext),
  );

describe.each(LIBRARIES)("%s", (library) => {
  test.each(PARAMETER_SETS)(
    "%s signatures under generated keys verify in every library",
    async (parameterSet) => {
      const signed = await withLibrary(library, url(library), parameterSet, async (adapter) => {
        const pair = await adapter.keygen();
        const signature = new Uint8Array(await adapter.sign(pair.privateKey, message, context));
        return { publicKey: await adapter.exportPublicKey(pair.publicKey), signature };
      });

      for (const verifier of LIBRARIES) {
        const verify = (signedMessage: typeof message, signedContext: typeof context) =>
          verifyWith(verifier, parameterSet, signed, signedMessage, signedContext);
        expect(await verify(message, context), verifier).toBe(true);
        expect(await verify(context, context), verifier).toBe(false);
        expect(await verify(message, new Uint8Array()), verifier).toBe(false);
      }
    },
  );

  test("every key and signature is fresh", async () => {
    await withLibrary(library, url(library), "ML-DSA-44", async (adapter) => {
      const [first, second] = [await adapter.keygen(), await adapter.keygen()];
      expect(await adapter.exportPublicKey(first.publicKey)).not.toEqual(
        await adapter.exportPublicKey(second.publicKey),
      );
      const sign = async () =>
        new Uint8Array(await adapter.sign(first.privateKey, message, context));
      expect(await sign()).not.toEqual(await sign());
    });
  });

  test("derives the RFC 10073 key, verifies the published signature and signs the representative", async () => {
    const representative = Uint8Array.from(examples.s.representative);
    const published = { publicKey, signature: Uint8Array.from(examples.s.signature) };
    expect(await verifyWith(library, "ML-DSA-87", published, representative, label)).toBe(true);

    const signature = await withLibrary(library, url(library), "ML-DSA-87", async (adapter) => {
      const pair = await adapter.fromSeed(seed);
      expect(await adapter.exportPublicKey(pair.publicKey)).toEqual(publicKey);
      return new Uint8Array(await adapter.sign(pair.privateKey, representative, label));
    });
    const verifier = library === "noble" ? "ml-dsa" : "noble";
    expect(
      await verifyWith(verifier, "ML-DSA-87", { publicKey, signature }, representative, label),
    ).toBe(true);
  });
});
