// Runs the installed package in ESM worker threads, each importing it by its bare specifier as an
// application's worker would.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

import { expect, inject, test } from "vitest";

import { loadPinnedInventory } from "../inventory/inventory.ts";
import { PARAMETER_SETS, type ParameterSet } from "../inventory/model.ts";

const script = join(inject("consumerDir"), "worker", "known-answers.mjs");
mkdirSync(join(script, ".."), { recursive: true });
writeFileSync(
  script,
  `import { parentPort, workerData } from "node:worker_threads";

let fetches = 0;
globalThis.fetch = () => {
  fetches += 1;
  throw new Error("the package must not fetch");
};
let compilations = 0;
WebAssembly.Module = new Proxy(WebAssembly.Module, {
  construct(target, args, newTarget) {
    compilations += 1;
    return Reflect.construct(target, args, newTarget);
  },
});

const { mlDsa44, mlDsa65, mlDsa87 } = await import("ml-dsa");
const sets = { "ML-DSA-44": mlDsa44, "ML-DSA-65": mlDsa65, "ML-DSA-87": mlDsa87 };
const lengths = Object.values(sets).map(
  ({ seedBytes, randomnessBytes, publicKeyBytes, signatureBytes }) =>
    [seedBytes, randomnessBytes, publicKeyBytes, signatureBytes],
);
const compilationsBeforeUse = compilations;
const results = workerData.map(({ set, seed, message, context, randomness }) => {
  const { keygen, sign, verify } = sets[set];
  const publicKey = keygen(seed);
  const signature = sign({ seed, message, context, randomness });
  return { publicKey, signature, valid: verify({ publicKey, message, context, signature }) };
});
parentPort.postMessage({ lengths, compilationsBeforeUse, compilations, fetches, results });
`,
);

interface KnownAnswer {
  readonly set: ParameterSet;
  readonly seed: Uint8Array;
  readonly message: Uint8Array;
  readonly context: Uint8Array;
  readonly randomness: Uint8Array;
  readonly publicKey: Uint8Array;
  readonly signature: Uint8Array;
}

const { applicable } = loadPinnedInventory();

/** The first pinned hedged ACVP sigGen case of each set that signs from a seed. */
const knownAnswers = PARAMETER_SETS.map((set): KnownAnswer => {
  for (const vector of applicable) {
    if (
      vector.kind === "acvp-siggen" &&
      vector.location.parameterSet === set &&
      vector.key.format === "seed" &&
      vector.input.signatureInterface === "external" &&
      vector.rnd !== undefined
    ) {
      const { seed } = vector.key;
      const { message, context } = vector.input;
      const { rnd: randomness, publicKey, signature } = vector;
      return { set, seed, message, context, randomness, publicKey, signature };
    }
  }
  throw new Error(`no hedged ACVP sigGen case from a seed for ${set}`);
});

/** Starts a worker on the known answers and resolves with the one message it posts. */
function runWorker(): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(script, { workerData: knownAnswers });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error(`the worker exited with ${code}`)));
  });
}

test("gives the known answers of all sets in concurrent ESM worker threads", async () => {
  const reports = await Promise.all([runWorker(), runWorker(), runWorker()]);

  for (const report of reports) {
    // Each worker reads the lengths before compiling, then compiles once for all three sets.
    expect(report).toEqual({
      lengths: [
        [32, 32, 1312, 2420],
        [32, 32, 1952, 3309],
        [32, 32, 2592, 4627],
      ],
      compilationsBeforeUse: 0,
      compilations: 1,
      fetches: 0,
      results: knownAnswers.map(({ publicKey, signature }) => ({
        publicKey: new Uint8Array(publicKey),
        signature: new Uint8Array(signature),
        valid: true,
      })),
    });
  }
});
