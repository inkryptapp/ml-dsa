# ml-dsa

> An independent WebAssembly build of mldsa-native, maintained by inkryptapp. This package is neither published nor endorsed by NIST or pq-code-package.

Generate ML-DSA public keys, sign messages and verify signatures ([FIPS 204](https://csrc.nist.gov/pubs/fips/204/final)) in JavaScript. One ES module contains everything: no dependencies, no separate `.wasm` file, and every call is synchronous. The cryptography is unmodified C code from [mldsa-native](https://github.com/pq-code-package/mldsa-native), compiled to WebAssembly.

The package covers pure ML-DSA-44, ML-DSA-65 and ML-DSA-87. It does not cover HashML-DSA, deterministic signing, expanded secret keys, key containers such as SPKI, or composite signatures.

## Status

The automated tests run every applicable NIST ACVP and Wycheproof vector and both ML-DSA-87 examples of RFC 10073 on Node.js 22 and the active LTS release. Support for the listed browsers, their workers and TypeScript 5.7 is a target that the tests do not prove yet. [Issue #21](https://github.com/inkryptapp/ml-dsa/issues/21) tracks them.

## Install

Until the first npm release, build a tarball from this repository with Node.js 22.22.1 or later and [pnpm](https://pnpm.io/installation):

```sh
git clone https://github.com/inkryptapp/ml-dsa.git
cd ml-dsa
pnpm install
npm pack
```

Then run `npm install <path to the .tgz file>` in your project.

## Sign and verify

```ts
import { mlDsa65 } from "ml-dsa";

// The seed is the private key. Generate one per key pair and store it protected.
const seed = crypto.getRandomValues(new Uint8Array(mlDsa65.seedBytes));
const publicKey = mlDsa65.keygen(seed);

const message = new TextEncoder().encode("Pay 10 EUR to Alice");
const context = new TextEncoder().encode("example.com payment v1");

// Draw new randomness for every signature. Never derive it from the seed.
const randomness = crypto.getRandomValues(new Uint8Array(mlDsa65.randomnessBytes));
const signature = mlDsa65.sign({ seed, message, randomness, context });

console.log(mlDsa65.verify({ publicKey, message, signature, context })); // true
console.log(mlDsa65.verify({ publicKey, message, signature })); // false
```

The last call returns `false` because it omits the context that the signature is bound to.

`mlDsa44`, `mlDsa65` and `mlDsa87` have the same members. The operations do not use `this`, so you can destructure them: `const { keygen, sign, verify } = mlDsa87`.

## Inputs and outputs

Every input and output is raw bytes in a `Uint8Array`, without PEM, DER or other framing.

The lengths are in bytes, and each object has them as properties:

| Object    | `seedBytes` | `randomnessBytes` | `publicKeyBytes` | `signatureBytes` |
| --------- | ----------: | ----------------: | ---------------: | ---------------: |
| `mlDsa44` |          32 |                32 |            1,312 |            2,420 |
| `mlDsa65` |          32 |                32 |            1,952 |            3,309 |
| `mlDsa87` |          32 |                32 |            2,592 |            4,627 |

- **Public key.** The raw public key, as FIPS 204 `pkEncode` writes it.
- **Signature.** The raw signature, as FIPS 204 `sigEncode` writes it.
- **Seed.** Anyone who has the seed can sign as you, and you cannot sign without it. Generate 32 bytes from a cryptographically secure source for each key pair. The package accepts every 32-byte seed, even all zeros, and cannot tell a weak one.
- **Randomness.** Draw 32 new bytes from a cryptographically secure source for each signature, independent of the seed and of earlier signatures. `sign` rejects 32 zero bytes, because they usually mean that a buffer was never filled. It cannot detect reused or predictable bytes.
- **Message.** At most 1,048,575 bytes. It may be empty.
- **Context.** The ML-DSA context, at most 255 bytes, binds a signature to one use. `verify` needs the same bytes that `sign` got. Leaving it out, `undefined` and an empty array all mean the empty context. `null` is an error.
- **Byte views.** Subarrays, Node.js `Buffer` objects and overlapping inputs work. Only the bytes of the view are read. Views over a `SharedArrayBuffer`, a resizable `ArrayBuffer` or a detached `ArrayBuffer` are errors, and nothing is converted from strings or arrays.
- **Ownership.** Each returned array is a new copy that belongs to you. The package never changes your inputs, and later calls never change earlier results.

### Composite signatures

A composite scheme such as [RFC 10073](https://www.rfc-editor.org/rfc/rfc10073.html) has its own application context, which is not the ML-DSA context. The application context goes into the composite message representative that your application builds. Pass that representative as `message` and the algorithm label as `context`. This package handles only the ML-DSA part. Your application builds the representative, makes the second signature and combines both.

## Results and errors

The first matching row decides the outcome:

| Order | Condition                                                                                                                                                                                              | Outcome             |
| ----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------- |
|     1 | A required option is missing or not an own property, there is an unknown option (an own enumerable string key), `context` is inherited, or a value is not a [usable `Uint8Array`](#inputs-and-outputs) | `TypeError`         |
|     2 | The seed or the randomness is not 32 bytes long, or the message or the context is too long                                                                                                             | `RangeError`        |
|     3 | `sign` gets 32 zero bytes as randomness                                                                                                                                                                | `TypeError`         |
|     4 | `verify` gets a public key or a signature of the wrong length                                                                                                                                          | `false`             |
|     5 | WebAssembly cannot start, the operation fails while it runs, or the memory cleanup after it fails                                                                                                      | Throws an exception |
|     6 | The signature does not match the public key, the message and the context                                                                                                                               | `false`             |

Rows 1 to 4 are decided before any input is copied into WebAssembly memory. Error messages may change, so do not depend on their text.

`false` is an answer about the signature. An exception says nothing about the signature, so treat it as neither valid nor invalid. A message or context from an untrusted sender can be too long, so handle the `RangeError` from `verify` too.

```ts
import { mlDsa65 } from "ml-dsa";

function outcome(operation: () => unknown): unknown {
  try {
    return operation();
  } catch (error) {
    return error instanceof Error ? error.name : error;
  }
}

const seed = crypto.getRandomValues(new Uint8Array(32));
const publicKey = mlDsa65.keygen(seed);
const message = new Uint8Array();
const zeros = new Uint8Array(32);
const shortSignature = new Uint8Array(100);
const longContext = new Uint8Array(256);

// Row 2 comes before row 3.
console.log(outcome(() => mlDsa65.sign({ seed: seed.subarray(1), message, randomness: zeros }))); // RangeError
console.log(outcome(() => mlDsa65.sign({ seed, message, randomness: zeros }))); // TypeError

// Row 2 comes before row 4.
const request = { publicKey, message, signature: shortSignature };
console.log(outcome(() => mlDsa65.verify({ ...request, context: longContext }))); // RangeError
console.log(outcome(() => mlDsa65.verify(request))); // false
```

After an exception you can call the package again. It never repeats a failed operation by itself. [SECURITY.md](https://github.com/inkryptapp/ml-dsa/blob/main/SECURITY.md#recovery-after-a-failure) describes what happens to its memory.

## Load the package

The package is an ES module only. It targets these hosts, but [not all of them are tested yet](#status):

| Host                                                              | Where                                                              |
| ----------------------------------------------------------------- | ------------------------------------------------------------------ |
| Node.js 22 or later                                               | Main thread and ES modules in `node:worker_threads`                |
| Safari 17.4 or later on macOS and iOS                             | Main thread, dedicated workers, shared workers and service workers |
| The latest three stable desktop versions of Chrome and of Firefox | Main thread, dedicated workers, shared workers and service workers |

For TypeScript, use version 5.7 or later with `strict`, target `ES2022` and the libraries `ES2022` and `ES2024.ArrayBuffer`. Add the library `WebWorker` for code that runs in a worker, or `DOM` for code that runs in a page. Set `module` to `nodenext`, or `moduleResolution` to `bundler`. Older resolution modes do not find the types. The declarations do not refer to DOM, worker or Node.js types.

Importing the package and reading the byte lengths does not start WebAssembly. The first call that needs it compiles the embedded module on the calling thread. Each page, worker or thread does this for itself and then keeps about 1.4 MB of [WebAssembly memory](https://github.com/inkryptapp/ml-dsa/blob/main/docs/wasm-build.md#memory-layout), which never grows. Each call blocks its thread until it returns, so move long work to a worker.

### Node.js worker threads

This file is the main program and its worker. Run it as an ES module: set `"type": "module"` in your `package.json` or use the extension `.mts`. Node.js 22.18 and later run the TypeScript directly. For an earlier version, compile it to JavaScript first.

```ts
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

import { mlDsa65 } from "ml-dsa";

if (isMainThread) {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const randomness = crypto.getRandomValues(new Uint8Array(32));
  const message = new TextEncoder().encode("Pay 10 EUR to Alice");
  const request = {
    publicKey: mlDsa65.keygen(seed),
    message,
    signature: mlDsa65.sign({ seed, message, randomness }),
  };

  const worker = new Worker(new URL(import.meta.url), { workerData: request });
  worker.once("message", (valid: boolean) => {
    console.log(valid); // true
  });
} else {
  parentPort?.postMessage(mlDsa65.verify(workerData));
}
```

### Browsers

With a bundler, import `"ml-dsa"`. It needs no WebAssembly plugin or setting.

Without a bundler, serve `node_modules/ml-dsa/dist/index.js` from your own origin and import it by URL. Use the URL in workers even if the page has an import map, because workers do not get that map. This script for a dedicated worker verifies signatures:

```js
// dedicated-worker.js
import { mlDsa65 } from "/assets/ml-dsa.js";

addEventListener("message", ({ data }) => {
  postMessage(mlDsa65.verify(data));
});
```

The other kinds of worker import the package in the same way but reply differently. A shared worker receives and answers messages on the port of its `connect` event, `event.ports[0]`. A service worker answers through `event.source` or through a port that came with the message.

These scripts use a static `import`, so the page must start each one as a module. Load the page script itself with `<script type="module" src="/page.js"></script>`, because it uses `await` at the top level. The calls are alternatives. Keep the one for the worker script that you wrote:

```js
// page.js
// Keep one of these calls. Only /dedicated-worker.js is shown above.
const dedicated = new Worker("/dedicated-worker.js", { type: "module" });
const shared = new SharedWorker("/shared-worker.js", { type: "module" });
const service = await navigator.serviceWorker.register("/service-worker.js", { type: "module" });
```

A service worker also needs a secure context (HTTPS or localhost), a script from the same origin, and static imports only. `import()` does not work there.

Whether you bundle the module or serve it yourself, you distribute code of this package and of the upstream projects. Include `LICENSE` and `THIRD_PARTY_NOTICES` from the package with your application.

### Content Security Policy

A policy that restricts scripts must allow WebAssembly compilation with `'wasm-unsafe-eval'`. Do not add `'unsafe-eval'`, which also allows JavaScript `eval`. Send this header with the page. `worker-src` lets the page start workers from its own origin:

```http
Content-Security-Policy: script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'
```

A worker that loads over HTTP or HTTPS follows the policy of its own response, not the policy of the page. If you restrict worker scripts, send this header with each one that uses the package:

```http
Content-Security-Policy: script-src 'self' 'wasm-unsafe-eval'
```

If the policy blocks compilation, the import, the byte lengths and the input checks still work. The first call that needs WebAssembly throws the browser's compilation error.

## Security

Read [SECURITY.md](https://github.com/inkryptapp/ml-dsa/blob/main/SECURITY.md) before you rely on this package. It has the threat model, the exact memory that each call clears, and the limits. In short:

- JavaScript in the same page or worker is trusted. Messages, public keys and signatures are not.
- The package keeps the safeguards of mldsa-native, such as its clearing of intermediate buffers and its barriers against compiler optimizations. [SECURITY.md](https://github.com/inkryptapp/ml-dsa/blob/main/SECURITY.md#upstream-countermeasures-and-timing) says how far they reach in WebAssembly.
- After each operation the package clears its own WebAssembly stack and working memory, but only while JavaScript can still run and the overwrite succeeds. Nothing is cleared after an abrupt end, such as a killed process or a terminated worker. The package also cannot clear your copies of the seed and randomness, CPU registers or the memory of the JavaScript engine.
- The package makes no constant-time claim for JavaScript or WebAssembly.

Report a vulnerability in private, as [SECURITY.md](https://github.com/inkryptapp/ml-dsa/blob/main/SECURITY.md#report-a-vulnerability) describes. Do not open a public issue for it.

## Rebuild the WebAssembly module

You can reproduce the embedded module from the pinned mldsa-native sources. In a clone of this repository you need Node.js 22.22.1 or later, pnpm, and Docker or Podman with support for `linux/amd64` images.

```sh
git submodule update --init vendor/mldsa-native
pnpm install
pnpm run verify:wasm
pnpm test
```

`verify:wasm` compiles the sources in a container image pinned by digest. It fails unless the result has the same bytes as the committed module. `pnpm test` packs a tarball from your clone and checks that its `dist/index.js` embeds that committed module. Neither command checks a copy that you installed from npm.

Equal bytes prove that the pinned sources, compiler and settings produce the module committed in your clone. They do not prove that the C code is correct, that the compiler can be trusted, or that the module runs in constant time.

The [build record](https://github.com/inkryptapp/ml-dsa/blob/main/docs/wasm-build.md) lists the toolchain, the settings and the module digest. Its [build audit](https://github.com/inkryptapp/ml-dsa/blob/main/docs/wasm-build.md#build-audit) covers the current module.

## License

[Apache-2.0](LICENSE). The embedded module contains code by the mldsa-native and mlkem-native project authors. [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES) has their copyright notices and license.
