# ml-dsa

> An independent WebAssembly build of mldsa-native, maintained by inkryptapp. This package is neither published nor endorsed by NIST or pq-code-package.

Auditable, synchronous [ML-DSA](https://csrc.nist.gov/pubs/fips/204/final) (FIPS 204) signatures for JavaScript, until every browser has them built in.

- **Auditable:** under 500 lines of handwritten TypeScript around unmodified C code from [mldsa-native](https://github.com/pq-code-package/mldsa-native). [Auditable does not mean audited](#audit-status).
- **Reproducible:** you can [rebuild the WebAssembly module](#rebuild-the-webassembly-module) from pinned sources and get the same bytes.
- **Tested:** it passes every applicable NIST ACVP and Wycheproof vector for all three parameter sets.
- **Small:** one ES module, 36 KB minified and with gzip, without dependencies or a separate `.wasm` file.
- **Works today:** it runs in Chrome, Firefox, Safari and Node.js, in pages and in workers.

> [!WARNING]
> This package contains cryptography. **Use it at your own risk.** Nobody has independently audited it, and it makes no constant-time claim. [Security](#security) lists what was done to make it safe and what that does not cover.

The package covers pure ML-DSA-44, ML-DSA-65 and ML-DSA-87. It does not cover HashML-DSA, deterministic signing, expanded secret keys, key containers such as SPKI, or composite signatures.

## Why start now

A large quantum computer could compute private keys from today's ECDSA, EdDSA and RSA public keys, and then forge signatures. Governments in the US and the EU have set target dates for the move to post-quantum signatures:

| Source                                                                                                                                              | Target dates                                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| US, [Executive Order 14412](https://www.whitehouse.gov/presidential-actions/2026/06/securing-the-nation-against-advanced-cryptographic-attacks/)    | Federal agencies use post-quantum signatures in their high value assets and high impact systems by the **end of 2031**.                                              |
| US, [NIST IR 8547](https://doi.org/10.6028/NIST.IR.8547)                                                                                            | ECDSA, EdDSA and RSA signatures are deprecated **after 2030** and disallowed **after 2035** under NIST standards.                                                    |
| EU, [coordinated roadmap](https://digital-strategy.ec.europa.eu/en/library/coordinated-implementation-roadmap-transition-post-quantum-cryptography) | Recommends that the transition starts by the **end of 2026** and is complete by the **end of 2030** for high-risk uses and the **end of 2035** for medium-risk uses. |

Start early, because the move takes years. Certificates, stored public keys, devices and every program that verifies a signature must change before the old algorithms fail. Documents and software that must stay verifiable for a long time need it first.

**ML-DSA does not give you forward secrecy.** Signatures prove who sent a message, but they do not hide it. Attackers can already record encrypted traffic to decrypt it later. Only a post-quantum key exchange, such as ML-KEM, protects against that, so plan that move as well.

### Use hybrid signatures

We recommend that you combine ML-DSA with a classical signature, such as Ed25519 or ECDSA, and accept a message only if both are valid. An attacker must then break both. This protects you if someone finds a flaw in ML-DSA or in a young implementation such as this one, and also if a quantum computer breaks the classical signature.

The German BSI [recommends quantum-safe schemes such as ML-DSA only in this combination](https://www.bsi.bund.de/dok/TR-02102-en) (TR-02102-1, section 5.3.4), and the EU roadmap prefers standardized hybrids where they are feasible. NIST permits hybrids but leaves the choice to you, because they add complexity.

[RFC 10073](https://www.rfc-editor.org/rfc/rfc10073.html) standardizes such composite signatures for X.509 certificates. This package makes only the ML-DSA part. [Composite signatures](#composite-signatures) describes what your application adds.

## A bridge to native ML-DSA

Browsers are adding ML-DSA to the Web Cryptography API, as the draft [Modern Algorithms in the Web Cryptography API](https://wicg.github.io/webcrypto-modern-algos/) describes. This package fills the gap until the browsers that you support have it. This was the state on 2026-12-30:

| Browser | ML-DSA in WebCrypto                                                                                                                                                                                                                                                                                   |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chrome  | **Available without a flag since Chrome 155**, released on [2026-10-06](https://chromiumdash.appspot.com/schedule) ([feature status](https://chromestatus.com/feature/5198951632470016))                                                                                                              |
| Firefox | Not available, and **no release date is announced**. The [code landed](https://bugzilla.mozilla.org/show_bug.cgi?id=2084912) in the Firefox 164 development cycle, but it is off by default. [Mozilla's next step](https://bugzilla.mozilla.org/show_bug.cgi?id=2105915) is to turn it on in Nightly. |
| Safari  | Not available, and **no release date is announced**. In April 2026, a WebKit engineer wrote that they are [looking at implementing it](https://github.com/WebKit/standards-positions/issues/641#issuecomment-4207266281).                                                                             |

The interface is designed to make the later switch simple. It uses the raw formats of WebCrypto, so your stored seeds, public keys and signatures stay valid. [Tests](https://github.com/inkryptapp/ml-dsa/tree/main/test/interop) check this in both directions against native WebCrypto in Chromium and Node.js.

|             | This package                                                 | WebCrypto                                                                                       |
| ----------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| Private key | `seed`                                                       | `await crypto.subtle.importKey("raw-seed", seed, "ML-DSA-65", false, ["sign"])`                 |
| Public key  | `publicKey`                                                  | `await crypto.subtle.importKey("raw-public", publicKey, "ML-DSA-65", true, ["verify"])`         |
| Sign        | `mlDsa65.sign({ seed, message, randomness, context })`       | `new Uint8Array(await crypto.subtle.sign({ name: "ML-DSA-65", context }, privateKey, message))` |
| Verify      | `mlDsa65.verify({ publicKey, message, signature, context })` | `await crypto.subtle.verify({ name: "ML-DSA-65", context }, publicKey, signature, message)`     |

Four things change when you switch:

- WebCrypto returns promises.
- It needs a secure context (HTTPS or localhost).
- It draws the signing randomness itself.
- `importKey` rejects a public key of the wrong length with a `DataError`, while `verify` in this package returns `false`.

If you hide the calls behind your own `async` functions now, only those functions change later.

## Status

0.5.0 is the first public release. The API can still change. During 0.x, a breaking change comes with a new minor version.

The automated tests run on the packed npm tarball. They cover:

- every applicable NIST ACVP and Wycheproof vector and both ML-DSA-87 examples of RFC 10073, on Node.js 22 and the active LTS release
- the page and all three kinds of worker in the Chromium, Firefox and WebKit builds of Playwright
- the type declarations with TypeScript 5.7 and the current version

Those browser builds are not the browsers that users install. The release therefore also passed in Chrome 157 to 159, Firefox 160 to 162, and Safari 27.2 on macOS and in the iOS Simulator. Safari 27.3 and Safari 17.4, the oldest supported version, were not tested. The [release evidence](https://github.com/inkryptapp/ml-dsa/blob/main/docs/release-evidence/0.5.0/README.md) has every run.

The [benchmarks](#benchmarks) of 2026-12-16 ran before the release and call the package 0.0.0. That build has the same `dist/index.js` as 0.5.0, byte for byte. Only the npm tarball grew, to 56,638 bytes.

## Install

```sh
npm install ml-dsa
```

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

The package is an ES module only. It supports these hosts:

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

Read [SECURITY.md](https://github.com/inkryptapp/ml-dsa/blob/main/SECURITY.md) before you rely on this package. It has the threat model, the exact memory that each call clears, and the limits.

### Audit status

**This package has not been independently audited.** The [build audit](https://github.com/inkryptapp/ml-dsa/blob/main/docs/wasm-build.md#build-audit) in this repository is the maintainers' own review of the WebAssembly build.

**mldsa-native has no known independent audit either.** One of its maintainers wrote in October 2026 that they are [not aware of any formal third-party security audit](https://github.com/pq-code-package/mldsa-native/issues/1483#issuecomment-6310421099). The project has had other scrutiny:

- It took part in [Patch the Planet](https://trailofbits.com/patch-the-planet/), a program in which Trail of Bits and OpenAI look for bugs in open-source projects.
- Its [CBMC proofs](https://github.com/pq-code-package/mldsa-native/blob/c9999d77599a9f0f0281ad745ad59a83f177b22c/README.md#formal-verification) show that the portable C code, which this package compiles, is free of several classes of undefined behavior, such as out-of-bounds memory access. They do not prove that the C code implements ML-DSA correctly, and they do not cover the compiled WebAssembly.
- Its HOL Light proofs cover assembly code that this package does not use.

### What was done to make it safe

- **Conformance.** The tests run every applicable NIST ACVP and Wycheproof vector, and fail if one is skipped. Vectors for features that the package lacks, such as HashML-DSA, do not apply.
- **Interoperability.** Native WebCrypto and this package accept each other's keys and signatures in the tests.
- **A thin layer.** The TypeScript code checks inputs, copies bytes and calls C. It contains no cryptography of its own, and it keeps the countermeasures of mldsa-native.
- **Strict inputs.** The package rejects shared, resizable and detached buffers, wrong lengths and unknown options before it copies anything. It also rejects signing randomness that is all zeros.
- **Memory clearing.** After each operation the package overwrites its WebAssembly stack and working memory with zeros. Tests check this after successes, C errors and exceptions. If the overwrite itself fails, the call throws an `AggregateError` and the package stops using that memory, but the memory may still hold secrets.
- **Supply chain.** There are no runtime dependencies. GitHub Actions builds each release and sends it to npm without a token, and a maintainer approves it with two-factor authentication. Run `npm audit signatures` to verify the provenance of your copy.

### What it does not protect against

- **Timing attacks.** The package makes no constant-time claim, because each JavaScript engine compiles the WebAssembly again. [SECURITY.md](https://github.com/inkryptapp/ml-dsa/blob/main/SECURITY.md#upstream-countermeasures-and-timing) says how far the upstream countermeasures reach.
- **Malicious JavaScript in the same page or worker.** It can read your seed. Messages, public keys and signatures may be untrusted.
- **Copies outside its own memory.** The package cannot clear your copies of the seed and randomness, CPU registers or the memory of the JavaScript engine. After an abrupt end, such as a killed process or a terminated worker, it clears nothing.
- **Weak randomness.** You supply the seed and the signing randomness, and the package cannot tell whether they are predictable or reused.

### Audit it yourself

Audit the release that you installed, not the `main` branch. These commands check 0.5.0 in a clone of this repository, with the tools that [Rebuild the WebAssembly module](#rebuild-the-webassembly-module) lists:

```sh
git checkout v0.5.0
git submodule update --init vendor/mldsa-native
pnpm install
pnpm exec playwright install --only-shell chromium firefox webkit
npm pack ml-dsa@0.5.0
pnpm run verify:wasm --tarball "$PWD/ml-dsa-0.5.0.tgz"
ML_DSA_TARBALL="$PWD/ml-dsa-0.5.0.tgz" pnpm test
```

1. Read `src/index.ts`, `src/runtime.ts` and `src/workspace.ts`. They are all of the handwritten code in the package.
2. Compare them with `dist/index.js` in the tarball from npm. It is not minified, and the only other content is the WebAssembly module in base64.
3. `verify:wasm` rebuilds the module from the pinned mldsa-native sources and compares it with the one in the tarball.
4. `pnpm test` runs the conformance tests on the tarball.

### Report a vulnerability

Report it in private, as [SECURITY.md](https://github.com/inkryptapp/ml-dsa/blob/main/SECURITY.md#report-a-vulnerability) describes. Do not open a public issue for it.

## Rebuild the WebAssembly module

You can reproduce the embedded module from the pinned mldsa-native sources. In a clone of this repository you need Node.js 22.22.1 or later, pnpm, and Docker or Podman with support for `linux/amd64` images.

```sh
git submodule update --init vendor/mldsa-native
pnpm install
pnpm exec playwright install --only-shell chromium firefox webkit
pnpm run verify:wasm
pnpm test
```

`verify:wasm` compiles the sources in a container image pinned by digest. It fails unless the result has the same bytes as the committed module. `pnpm test` packs a tarball from your clone and checks that its `dist/index.js` embeds that committed module. Neither command checks a copy that you installed from npm. [Audit it yourself](#audit-it-yourself) shows how to check a release.

Equal bytes prove that the pinned sources, compiler and settings produce the module committed in your clone. They do not prove that the C code is correct, that the compiler can be trusted, or that the module runs in constant time.

The [build record](https://github.com/inkryptapp/ml-dsa/blob/main/docs/wasm-build.md) lists the toolchain, the settings and the module digest. Its [build audit](https://github.com/inkryptapp/ml-dsa/blob/main/docs/wasm-build.md#build-audit) covers the current module.

## Benchmarks

Measured on 2026-12-16 on one Apple M1 Pro with 16 GiB of memory and macOS 27.2.1 (26B131). These figures describe this host, these browser versions and this build. They are not a speed guarantee. [docs/benchmark.md](https://github.com/inkryptapp/ml-dsa/blob/main/docs/benchmark.md) describes the method, its limits and how to repeat it.

- Build: revision `403d0f11c07b134c6c4c45ed7eabca0c54821d28`, npm tarball SHA-256 `bb7bc6f140925fc2677e8aff5d546801c8072fde6af6321aa7a7e53713bad3e7`
- Bundles: rolldown 1.4.0, minified, all three parameter sets, the same settings for each library
- Raw data: [Chrome 159.0.8154.59](https://github.com/inkryptapp/ml-dsa/blob/main/docs/benchmarks/2026-12-16-chrome.json), [Firefox 162.0.1](https://github.com/inkryptapp/ml-dsa/blob/main/docs/benchmarks/2026-12-16-firefox.json), [Safari 27.2](https://github.com/inkryptapp/ml-dsa/blob/main/docs/benchmarks/2026-12-16-safari.json)

The libraries do different work in the same operation:

| Library                   | Timed key generation                                                        | Timed signing                                                                       | Expands the seed in each signature |
| ------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------- |
| ml-dsa 0.0.0              | Draws the seed with `crypto.getRandomValues` and derives the raw public key | Draws the randomness with `crypto.getRandomValues` and signs from the retained seed | **Yes**                            |
| @noble/post-quantum 0.8.0 | Draws the seed and returns both keys                                        | Uses the expanded secret key and draws the randomness                               | No                                 |
| mldsa-wasm 0.0.4          | Draws the seed and resolves to key objects                                  | Uses the prepared private key and draws the randomness                              | No                                 |

### Size

Bytes. The bundle includes runtime dependencies and the embedded WebAssembly, so do not add the last column to it. The tarball is the package alone: npm also installs `@noble/curves` and `@noble/hashes` for Noble, which its tarball size excludes.

| Library                   | npm tarball | Minified bundle | Bundle, gzip | Raw WebAssembly                                    |
| ------------------------- | ----------- | --------------- | ------------ | -------------------------------------------------- |
| ml-dsa 0.0.0              | 39,565      | 112,010         | 36,198       | 79,912                                             |
| @noble/post-quantum 0.8.0 | 221,323     | 27,790          | 9,301        | N/A: the library is JavaScript without WebAssembly |
| mldsa-wasm 0.0.4          | 48,830      | 135,204         | 37,662       | 74,387                                             |

### Startup

Median (p25–p75) of 20 trials, each in a new worker that exists before the clock starts. The first key generation uses ML-DSA-87 and includes WebAssembly initialization. HTTP caching was off, but a browser may reuse compiled code. The smallest clock step seen was 0.00500 ms in Chrome 159.0.8154.59, 0.0200 ms in Firefox 162.0.1, 0.0200 ms in Safari 27.2.

| Browser              | Library                   | Import              | First key generation | Total               |
| -------------------- | ------------------------- | ------------------- | -------------------- | ------------------- |
| Chrome 159.0.8154.59 | ml-dsa 0.0.0              | 1.56 ms (1.44–1.69) | 2.52 ms (2.51–2.57)  | 4.09 ms (3.97–4.31) |
| Chrome 159.0.8154.59 | @noble/post-quantum 0.8.0 | 1.85 ms (1.76–2.15) | 7.77 ms (7.66–7.89)  | 9.78 ms (9.53–9.88) |
| Chrome 159.0.8154.59 | mldsa-wasm 0.0.4          | 1.85 ms (1.82–1.89) | 3.34 ms (3.26–3.39)  | 5.22 ms (5.09–5.28) |
| Firefox 162.0.1      | ml-dsa 0.0.0              | 1.76 ms (1.63–2.53) | 2.42 ms (2.28–2.59)  | 4.24 ms (3.90–5.22) |
| Firefox 162.0.1      | @noble/post-quantum 0.8.0 | 2.33 ms (2.04–2.86) | 9.11 ms (8.82–9.50)  | 11.6 ms (10.9–13.3) |
| Firefox 162.0.1      | mldsa-wasm 0.0.4          | 1.98 ms (1.90–2.50) | 3.56 ms (3.43–3.79)  | 5.57 ms (5.39–6.21) |
| Safari 27.2          | ml-dsa 0.0.0              | 3.02 ms (2.64–5.11) | 3.26 ms (3.08–3.45)  | 6.51 ms (5.90–9.44) |
| Safari 27.2          | @noble/post-quantum 0.8.0 | 3.25 ms (3.11–6.50) | 8.49 ms (8.17–8.98)  | 11.7 ms (11.4–15.4) |
| Safari 27.2          | mldsa-wasm 0.0.4          | 4.33 ms (3.52–5.43) | 5.37 ms (5.11–6.01)  | 9.78 ms (8.90–11.8) |

### Repeated operations

Median (p25–p75) of the average time per operation in each of 30 batches, then operations per second from the median. These are batch statistics, not the spread of single operations. mldsa-wasm wipes discarded keys later, in a `FinalizationRegistry` callback that runs between the batches, so its times exclude that cleanup. ml-dsa and Noble clear their own working memory before they return. They leave the returned seed or secret key to the caller, and the benchmark does not wipe it.

† The slowest batch took at least twice the time per operation of the fastest batch or of the warm-up. The median may describe only one of two speeds, so do not compare it. The raw data has every batch.

<details>
<summary>Chrome 159.0.8154.59</summary>

| Workload                          | ml-dsa 0.0.0                        | @noble/post-quantum 0.8.0       | mldsa-wasm 0.0.4                    |
| --------------------------------- | ----------------------------------- | ------------------------------- | ----------------------------------- |
| ML-DSA-44 keygen                  | 0.0511 ms (0.0508–0.0514), 19,567/s | 0.189 ms (0.188–0.190), 5,304/s | 0.0529 ms (0.0526–0.0536), 18,903/s |
| ML-DSA-44 sign, 32 bytes          | 0.226 ms (0.222–0.230), 4,424/s     | 0.423 ms (0.414–0.431), 2,362/s | 0.182 ms (0.179–0.184), 5,509/s     |
| ML-DSA-44 sign, 130 bytes         | 0.227 ms (0.224–0.232), 4,406/s     | 0.416 ms (0.407–0.424), 2,406/s | 0.180 ms (0.178–0.183), 5,552/s     |
| ML-DSA-44 sign, 1,024 bytes       | 0.229 ms (0.225–0.233), 4,370/s     | 0.429 ms (0.415–0.438), 2,332/s | 0.183 ms (0.180–0.186), 5,453/s     |
| ML-DSA-44 sign, 65,536 bytes      | 0.349 ms (0.346–0.355), 2,864/s     | 1.31 ms (1.17–1.43), 764/s      | 0.306 ms (0.300–0.310), 3,272/s     |
| ML-DSA-44 sign, 1,048,575 bytes   | 2.21 ms (2.21–2.22), 452/s          | 14.9 ms (12.4–16.9), 67/s       | 2.20 ms (2.18–2.21), 455/s          |
| ML-DSA-44 verify, 32 bytes        | 0.0524 ms (0.0523–0.0527), 19,072/s | 0.147 ms (0.146–0.150), 6,804/s | 0.0503 ms (0.0502–0.0504), 19,892/s |
| ML-DSA-44 verify, 130 bytes       | 0.0529 ms (0.0526–0.0536), 18,918/s | 0.146 ms (0.144–0.146), 6,861/s | 0.0505 ms (0.0505–0.0506), 19,783/s |
| ML-DSA-44 verify, 1,024 bytes     | 0.0546 ms (0.0542–0.0551), 18,332/s | 0.165 ms (0.163–0.169), 6,069/s | 0.0527 ms (0.0524–0.0534), 18,976/s |
| ML-DSA-44 verify, 65,536 bytes    | 0.178 ms (0.177–0.178), 5,630/s     | 1.14 ms (1.13–1.15), 877/s      | 0.177 ms (0.176–0.177), 5,664/s     |
| ML-DSA-44 verify, 1,048,575 bytes | 2.04 ms (2.03–2.05), 491/s          | 16.5 ms (16.4–16.6), 61/s       | 2.06 ms (2.06–2.06), 486/s          |
| ML-DSA-65 keygen                  | 0.0980 ms (0.0969–0.0990), 10,201/s | 0.372 ms (0.366–0.377), 2,691/s | 0.0993 ms (0.0980–0.101), 10,069/s  |
| ML-DSA-65 sign, 32 bytes          | 0.381 ms (0.375–0.389), 2,621/s     | 0.728 ms (0.708–0.757), 1,374/s | 0.295 ms (0.287–0.306), 3,393/s     |
| ML-DSA-65 sign, 130 bytes         | 0.376 ms (0.368–0.380), 2,659/s     | 0.678 ms (0.657–0.697), 1,475/s | 0.291 ms (0.286–0.298), 3,436/s     |
| ML-DSA-65 sign, 1,024 bytes       | 0.376 ms (0.369–0.380), 2,662/s     | 0.690 ms (0.664–0.712), 1,449/s | 0.289 ms (0.281–0.296), 3,461/s     |
| ML-DSA-65 sign, 65,536 bytes      | 0.501 ms (0.489–0.508), 1,998/s     | 1.62 ms (1.42–1.72), 618/s      | 0.418 ms (0.406–0.423), 2,395/s     |
| ML-DSA-65 sign, 1,048,575 bytes   | 2.35 ms (2.34–2.37), 426/s          | 14.8 ms (12.6–17.2), 67/s       | 2.31 ms (2.29–2.33), 433/s          |
| ML-DSA-65 verify, 32 bytes        | 0.0837 ms (0.0833–0.0846), 11,943/s | 0.268 ms (0.263–0.272), 3,735/s | 0.0821 ms (0.0821–0.0824), 12,177/s |
| ML-DSA-65 verify, 130 bytes       | 0.0840 ms (0.0838–0.0851), 11,903/s | 0.261 ms (0.259–0.265), 3,830/s | 0.0852 ms (0.0848–0.0856), 11,737/s |
| ML-DSA-65 verify, 1,024 bytes     | 0.0876 ms (0.0872–0.0883), 11,420/s | 0.302 ms (0.298–0.310), 3,311/s | 0.0861 ms (0.0858–0.0869), 11,616/s |
| ML-DSA-65 verify, 65,536 bytes    | 0.210 ms (0.209–0.210), 4,772/s     | 1.29 ms (1.29–1.30), 773/s      | 0.212 ms (0.210–0.214), 4,723/s     |
| ML-DSA-65 verify, 1,048,575 bytes | 2.12 ms (2.11–2.13), 472/s          | 17.1 ms (17.0–17.2), 58/s       | 2.17 ms (2.14–2.22), 461/s          |
| ML-DSA-87 keygen                  | 0.147 ms (0.145–0.148), 6,823/s     | 0.628 ms (0.618–0.636), 1,592/s | 0.147 ms (0.146–0.149), 6,793/s     |
| ML-DSA-87 sign, 32 bytes          | 0.523 ms (0.515–0.533), 1,912/s     | 1.02 ms (1.01–1.06), 977/s      | 0.397 ms (0.386–0.405), 2,518/s     |
| ML-DSA-87 sign, 130 bytes         | 0.527 ms (0.520–0.539), 1,897/s     | 1.03 ms (1.00–1.07), 970/s      | 0.389 ms (0.381–0.396), 2,574/s     |
| ML-DSA-87 sign, 1,024 bytes       | 0.511 ms (0.499–0.521), 1,958/s     | 0.992 ms (0.975–1.02), 1,008/s  | 0.382 ms (0.374–0.391), 2,616/s     |
| ML-DSA-87 sign, 65,536 bytes      | 0.632 ms (0.622–0.645), 1,582/s     | 1.96 ms (1.93–2.00), 511/s      | 0.503 ms (0.495–0.511), 1,990/s     |
| ML-DSA-87 sign, 1,048,575 bytes   | 2.53 ms (2.51–2.55), 395/s          | 13.1 ms (12.9–13.2), 77/s       | 2.41 ms (2.40–2.44), 415/s          |
| ML-DSA-87 verify, 32 bytes        | 0.140 ms (0.139–0.141), 7,163/s     | 0.533 ms (0.523–0.538), 1,876/s | 0.139 ms (0.138–0.140), 7,198/s     |
| ML-DSA-87 verify, 130 bytes       | 0.140 ms (0.139–0.141), 7,121/s     | 0.539 ms (0.533–0.547), 1,854/s | 0.139 ms (0.138–0.139), 7,219/s     |
| ML-DSA-87 verify, 1,024 bytes     | 0.141 ms (0.140–0.142), 7,106/s     | 0.531 ms (0.525–0.533), 1,884/s | 0.141 ms (0.140–0.142), 7,114/s     |
| ML-DSA-87 verify, 65,536 bytes    | 0.263 ms (0.263–0.264), 3,804/s     | 1.53 ms (1.52–1.54), 654/s      | 0.265 ms (0.264–0.267), 3,781/s     |
| ML-DSA-87 verify, 1,048,575 bytes | 2.12 ms (2.12–2.13), 472/s          | 16.9 ms (16.8–16.9), 59/s       | 2.15 ms (2.15–2.16), 465/s          |
| ML-DSA-87 sign, RFC 10073         | 0.500 ms (0.490–0.510), 2,001/s     | 0.938 ms (0.918–0.971), 1,066/s | 0.373 ms (0.364–0.384), 2,682/s     |
| ML-DSA-87 verify, RFC 10073       | 0.139 ms (0.138–0.139), 7,216/s     | 0.534 ms (0.528–0.540), 1,871/s | 0.138 ms (0.137–0.138), 7,271/s     |

</details>

<details>
<summary>Firefox 162.0.1</summary>

| Workload                          | ml-dsa 0.0.0                        | @noble/post-quantum 0.8.0         | mldsa-wasm 0.0.4                    |
| --------------------------------- | ----------------------------------- | --------------------------------- | ----------------------------------- |
| ML-DSA-44 keygen                  | 0.0595 ms (0.0592–0.0602), 16,820/s | 0.143 ms (0.142–0.146), 6,984/s   | 0.0622 ms (0.0615–0.0630), 16,082/s |
| ML-DSA-44 sign, 32 bytes          | 0.264 ms (0.260–0.269), 3,782/s     | 0.398 ms (0.382–0.406), 2,515/s   | 0.235 ms (0.220–0.252), 4,249/s     |
| ML-DSA-44 sign, 130 bytes         | 0.265 ms (0.259–0.270), 3,773/s     | 0.387 ms (0.381–0.395), 2,586/s   | 0.224 ms (0.220–0.229), 4,466/s     |
| ML-DSA-44 sign, 1,024 bytes       | 0.265 ms (0.262–0.268), 3,780/s     | 0.399 ms (0.391–0.409), 2,504/s   | 0.224 ms (0.219–0.228), 4,462/s     |
| ML-DSA-44 sign, 65,536 bytes      | 0.414 ms (0.408–0.420), 2,414/s     | 1.09 ms (1.06–3.24), 915/s †      | 0.376 ms (0.369–0.383), 2,662/s     |
| ML-DSA-44 sign, 1,048,575 bytes   | 2.62 ms (2.60–2.63), 381/s          | 35.2 ms (35.0–35.5), 28/s †       | 2.61 ms (2.61–2.63), 383/s          |
| ML-DSA-44 verify, 32 bytes        | 0.0615 ms (0.0610–0.0629), 16,260/s | 0.445 ms (0.145–0.447), 2,247/s † | 0.0619 ms (0.0618–0.0622), 16,149/s |
| ML-DSA-44 verify, 130 bytes       | 0.0621 ms (0.0611–0.0629), 16,112/s | 0.146 ms (0.146–0.147), 6,843/s   | 0.0623 ms (0.0622–0.0625), 16,049/s |
| ML-DSA-44 verify, 1,024 bytes     | 0.0644 ms (0.0634–0.0653), 15,525/s | 0.156 ms (0.155–0.157), 6,416/s   | 0.0644 ms (0.0643–0.0644), 15,540/s |
| ML-DSA-44 verify, 65,536 bytes    | 0.209 ms (0.209–0.211), 4,773/s     | 0.815 ms (0.813–0.822), 1,228/s † | 0.211 ms (0.211–0.212), 4,730/s     |
| ML-DSA-44 verify, 1,048,575 bytes | 2.41 ms (2.41–2.42), 414/s          | 10.9 ms (10.9–11.0), 92/s         | 2.45 ms (2.44–2.45), 409/s          |
| ML-DSA-65 keygen                  | 0.113 ms (0.112–0.114), 8,859/s     | 0.831 ms (0.260–0.833), 1,203/s † | 0.117 ms (0.116–0.119), 8,571/s     |
| ML-DSA-65 sign, 32 bytes          | 0.424 ms (0.415–0.435), 2,356/s     | 0.621 ms (0.604–0.648), 1,611/s † | 0.354 ms (0.345–0.361), 2,821/s     |
| ML-DSA-65 sign, 130 bytes         | 0.422 ms (0.414–0.431), 2,369/s     | 0.630 ms (0.609–0.649), 1,587/s   | 0.349 ms (0.339–0.360), 2,866/s     |
| ML-DSA-65 sign, 1,024 bytes       | 0.422 ms (0.415–0.429), 2,367/s     | 0.634 ms (0.626–0.653), 1,578/s   | 0.349 ms (0.340–0.356), 2,869/s     |
| ML-DSA-65 sign, 65,536 bytes      | 0.566 ms (0.556–0.579), 1,765/s     | 3.68 ms (1.34–3.78), 271/s †      | 0.501 ms (0.491–0.513), 1,995/s     |
| ML-DSA-65 sign, 1,048,575 bytes   | 2.76 ms (2.73–2.80), 362/s          | 11.4 ms (11.3–11.5), 88/s         | 2.72 ms (2.71–2.74), 367/s          |
| ML-DSA-65 verify, 32 bytes        | 0.0973 ms (0.0965–0.0980), 10,278/s | 0.237 ms (0.237–0.238), 4,218/s   | 0.0993 ms (0.0992–0.0996), 10,074/s |
| ML-DSA-65 verify, 130 bytes       | 0.0968 ms (0.0964–0.0980), 10,326/s | 0.242 ms (0.239–0.772), 4,135/s † | 0.0995 ms (0.0994–0.0998), 10,053/s |
| ML-DSA-65 verify, 1,024 bytes     | 0.0992 ms (0.0986–0.100), 10,082/s  | 0.248 ms (0.248–0.250), 4,026/s   | 0.102 ms (0.102–0.102), 9,828/s     |
| ML-DSA-65 verify, 65,536 bytes    | 0.243 ms (0.243–0.244), 4,114/s     | 0.913 ms (0.905–2.90), 1,095/s †  | 0.249 ms (0.249–0.250), 4,017/s     |
| ML-DSA-65 verify, 1,048,575 bytes | 2.43 ms (2.43–2.44), 412/s          | 11.0 ms (11.0–11.0), 91/s         | 2.49 ms (2.49–2.50), 402/s          |
| ML-DSA-87 keygen                  | 0.159 ms (0.158–0.160), 6,289/s     | 0.416 ms (0.413–0.428), 2,403/s   | 0.166 ms (0.165–0.168), 6,035/s     |
| ML-DSA-87 sign, 32 bytes          | 0.567 ms (0.553–0.587), 1,762/s     | 2.01 ms (0.819–2.18), 499/s †     | 0.440 ms (0.430–0.449), 2,272/s     |
| ML-DSA-87 sign, 130 bytes         | 0.567 ms (0.557–0.578), 1,765/s     | 1.50 ms (0.832–2.19), 668/s †     | 0.438 ms (0.425–0.446), 2,282/s     |
| ML-DSA-87 sign, 1,024 bytes       | 0.567 ms (0.556–0.577), 1,763/s     | 0.819 ms (0.806–0.879), 1,221/s   | 0.444 ms (0.433–0.454), 2,251/s     |
| ML-DSA-87 sign, 65,536 bytes      | 0.717 ms (0.706–0.735), 1,395/s     | 1.47 ms (1.46–1.49), 679/s        | 0.590 ms (0.582–0.607), 1,694/s     |
| ML-DSA-87 sign, 1,048,575 bytes   | 2.90 ms (2.88–2.93), 345/s          | 36.4 ms (36.1–36.7), 27/s †       | 2.83 ms (2.80–2.86), 353/s          |
| ML-DSA-87 verify, 32 bytes        | 0.159 ms (0.158–0.159), 6,300/s     | 0.409 ms (0.408–0.412), 2,444/s   | 0.163 ms (0.163–0.164), 6,131/s     |
| ML-DSA-87 verify, 130 bytes       | 0.159 ms (0.158–0.160), 6,280/s     | 0.411 ms (0.409–1.12), 2,436/s †  | 0.163 ms (0.163–0.164), 6,118/s     |
| ML-DSA-87 verify, 1,024 bytes     | 0.161 ms (0.161–0.162), 6,204/s     | 0.420 ms (0.419–0.421), 2,384/s   | 0.166 ms (0.166–0.166), 6,038/s     |
| ML-DSA-87 verify, 65,536 bytes    | 0.305 ms (0.304–0.306), 3,279/s     | 1.09 ms (1.08–3.48), 917/s †      | 0.312 ms (0.312–0.313), 3,201/s     |
| ML-DSA-87 verify, 1,048,575 bytes | 2.49 ms (2.49–2.51), 401/s          | 35.7 ms (35.5–35.8), 28/s †       | 2.54 ms (2.54–2.56), 393/s          |
| ML-DSA-87 sign, RFC 10073         | 0.566 ms (0.553–0.575), 1,765/s     | 2.11 ms (0.814–2.21), 474/s †     | 0.440 ms (0.429–0.451), 2,275/s     |
| ML-DSA-87 verify, RFC 10073       | 0.159 ms (0.158–0.160), 6,285/s     | 0.410 ms (0.409–0.412), 2,437/s   | 0.164 ms (0.163–0.164), 6,115/s     |

</details>

<details>
<summary>Safari 27.2</summary>

| Workload                          | ml-dsa 0.0.0                        | @noble/post-quantum 0.8.0           | mldsa-wasm 0.0.4                    |
| --------------------------------- | ----------------------------------- | ----------------------------------- | ----------------------------------- |
| ML-DSA-44 keygen                  | 0.0555 ms (0.0549–0.0564), 18,023/s | 0.105 ms (0.104–0.109), 9,488/s     | 0.0577 ms (0.0570–0.0589), 17,333/s |
| ML-DSA-44 sign, 32 bytes          | 0.239 ms (0.236–0.245), 4,180/s     | 0.287 ms (0.281–0.294), 3,482/s     | 0.194 ms (0.190–0.198), 5,147/s     |
| ML-DSA-44 sign, 130 bytes         | 0.235 ms (0.231–0.240), 4,252/s     | 0.273 ms (0.268–0.279), 3,656/s     | 0.196 ms (0.190–0.201), 5,097/s     |
| ML-DSA-44 sign, 1,024 bytes       | 0.235 ms (0.231–0.236), 4,262/s     | 0.281 ms (0.277–0.286), 3,559/s     | 0.190 ms (0.185–0.194), 5,252/s     |
| ML-DSA-44 sign, 65,536 bytes      | 0.372 ms (0.367–0.375), 2,689/s     | 0.715 ms (0.710–0.726), 1,399/s     | 0.332 ms (0.328–0.338), 3,016/s     |
| ML-DSA-44 sign, 1,048,575 bytes   | 2.45 ms (2.45–2.46), 408/s          | 7.22 ms (7.19–7.27), 138/s          | 2.48 ms (2.47–2.49), 403/s          |
| ML-DSA-44 verify, 32 bytes        | 0.0563 ms (0.0560–0.0570), 17,771/s | 0.0976 ms (0.0970–0.0979), 10,246/s | 0.0540 ms (0.0539–0.0541), 18,520/s |
| ML-DSA-44 verify, 130 bytes       | 0.0565 ms (0.0560–0.0569), 17,688/s | 0.0984 ms (0.0980–0.0992), 10,159/s | 0.0548 ms (0.0542–0.0551), 18,256/s |
| ML-DSA-44 verify, 1,024 bytes     | 0.0574 ms (0.0566–0.0584), 17,408/s | 0.104 ms (0.104–0.105), 9,570/s     | 0.0564 ms (0.0562–0.0567), 17,730/s |
| ML-DSA-44 verify, 65,536 bytes    | 0.194 ms (0.193–0.195), 5,152/s     | 0.533 ms (0.530–0.541), 1,876/s     | 0.196 ms (0.196–0.197), 5,092/s     |
| ML-DSA-44 verify, 1,048,575 bytes | 2.25 ms (2.25–2.27), 444/s          | 7.01 ms (7.00–7.03), 143/s          | 2.32 ms (2.32–2.33), 431/s          |
| ML-DSA-65 keygen                  | 0.103 ms (0.102–0.103), 9,754/s     | 0.173 ms (0.172–0.173), 5,785/s     | 0.104 ms (0.104–0.104), 9,628/s     |
| ML-DSA-65 sign, 32 bytes          | 0.365 ms (0.358–0.372), 2,737/s     | 0.429 ms (0.416–0.435), 2,334/s     | 0.292 ms (0.286–0.298), 3,420/s     |
| ML-DSA-65 sign, 130 bytes         | 0.364 ms (0.358–0.369), 2,748/s     | 0.433 ms (0.425–0.449), 2,310/s     | 0.296 ms (0.292–0.301), 3,379/s     |
| ML-DSA-65 sign, 1,024 bytes       | 0.370 ms (0.359–0.375), 2,699/s     | 0.432 ms (0.421–0.447), 2,316/s     | 0.298 ms (0.291–0.302), 3,359/s     |
| ML-DSA-65 sign, 65,536 bytes      | 0.502 ms (0.489–0.506), 1,993/s     | 0.866 ms (0.862–0.880), 1,154/s     | 0.441 ms (0.438–0.448), 2,265/s     |
| ML-DSA-65 sign, 1,048,575 bytes   | 2.55 ms (2.54–2.57), 392/s          | 7.32 ms (7.29–7.36), 137/s          | 2.56 ms (2.54–2.58), 391/s          |
| ML-DSA-65 verify, 32 bytes        | 0.0877 ms (0.0873–0.0879), 11,402/s | 0.156 ms (0.155–0.156), 6,421/s     | 0.0876 ms (0.0875–0.0880), 11,417/s |
| ML-DSA-65 verify, 130 bytes       | 0.0880 ms (0.0875–0.0882), 11,369/s | 0.158 ms (0.157–0.158), 6,332/s     | 0.0880 ms (0.0879–0.0882), 11,365/s |
| ML-DSA-65 verify, 1,024 bytes     | 0.0903 ms (0.0900–0.0904), 11,079/s | 0.164 ms (0.163–0.164), 6,113/s     | 0.0900 ms (0.0899–0.0902), 11,109/s |
| ML-DSA-65 verify, 65,536 bytes    | 0.225 ms (0.224–0.226), 4,440/s     | 0.590 ms (0.589–0.593), 1,694/s     | 0.230 ms (0.230–0.231), 4,350/s     |
| ML-DSA-65 verify, 1,048,575 bytes | 2.27 ms (2.27–2.28), 440/s          | 7.12 ms (7.10–7.15), 140/s          | 2.39 ms (2.36–2.41), 419/s          |
| ML-DSA-87 keygen                  | 0.146 ms (0.145–0.146), 6,864/s     | 0.280 ms (0.278–0.281), 3,572/s     | 0.148 ms (0.148–0.149), 6,752/s     |
| ML-DSA-87 sign, 32 bytes          | 0.503 ms (0.495–0.520), 1,989/s     | 0.560 ms (0.542–0.568), 1,786/s     | 0.374 ms (0.366–0.381), 2,677/s     |
| ML-DSA-87 sign, 130 bytes         | 0.503 ms (0.493–0.512), 1,988/s     | 0.557 ms (0.543–0.569), 1,795/s     | 0.372 ms (0.363–0.380), 2,688/s     |
| ML-DSA-87 sign, 1,024 bytes       | 0.506 ms (0.496–0.516), 1,977/s     | 0.566 ms (0.556–0.574), 1,766/s     | 0.374 ms (0.369–0.380), 2,677/s     |
| ML-DSA-87 sign, 65,536 bytes      | 0.643 ms (0.633–0.652), 1,554/s     | 0.994 ms (0.974–1.01), 1,006/s      | 0.515 ms (0.511–0.523), 1,940/s     |
| ML-DSA-87 sign, 1,048,575 bytes   | 2.71 ms (2.69–2.79), 369/s          | 7.58 ms (7.54–7.64), 132/s          | 2.66 ms (2.63–2.68), 376/s          |
| ML-DSA-87 verify, 32 bytes        | 0.144 ms (0.144–0.145), 6,934/s     | 0.269 ms (0.269–0.270), 3,711/s     | 0.146 ms (0.146–0.147), 6,832/s     |
| ML-DSA-87 verify, 130 bytes       | 0.145 ms (0.144–0.145), 6,916/s     | 0.270 ms (0.269–0.271), 3,706/s     | 0.147 ms (0.146–0.147), 6,823/s     |
| ML-DSA-87 verify, 1,024 bytes     | 0.146 ms (0.145–0.147), 6,840/s     | 0.273 ms (0.272–0.275), 3,660/s     | 0.149 ms (0.149–0.149), 6,717/s     |
| ML-DSA-87 verify, 65,536 bytes    | 0.282 ms (0.281–0.283), 3,546/s     | 0.701 ms (0.699–0.704), 1,427/s     | 0.289 ms (0.288–0.289), 3,463/s     |
| ML-DSA-87 verify, 1,048,575 bytes | 2.33 ms (2.33–2.34), 429/s          | 7.21 ms (7.19–7.24), 139/s          | 2.42 ms (2.41–2.42), 414/s          |
| ML-DSA-87 sign, RFC 10073         | 0.499 ms (0.496–0.509), 2,002/s     | 0.557 ms (0.545–0.573), 1,794/s     | 0.370 ms (0.367–0.375), 2,699/s     |
| ML-DSA-87 verify, RFC 10073       | 0.144 ms (0.143–0.145), 6,947/s     | 0.268 ms (0.267–0.269), 3,734/s     | 0.146 ms (0.146–0.147), 6,830/s     |

</details>

### Memory

The page columns estimate the whole page with its workers, not the library. They do not show peak use.

| Browser              | Library                   | Page before initialization | Page after warm-up | WebAssembly linear memory                          |
| -------------------- | ------------------------- | -------------------------- | ------------------ | -------------------------------------------------- |
| Chrome 159.0.8154.59 | ml-dsa 0.0.0              | 3.40 MiB                   | 4.71 MiB           | 1.31 MiB                                           |
| Chrome 159.0.8154.59 | @noble/post-quantum 0.8.0 | 3.40 MiB                   | 4.83 MiB           | N/A: the library is JavaScript without WebAssembly |
| Chrome 159.0.8154.59 | mldsa-wasm 0.0.4          | 3.41 MiB                   | 4.87 MiB           | 16.31 MiB                                          |

Page memory cannot be measured in Firefox 162.0.1 and Safari 27.2, because `measureUserAgentSpecificMemory()` does not exist there. For them, the figures above are only a rough reference.

## License

[Apache-2.0](LICENSE). The embedded module contains code by the mldsa-native and mlkem-native project authors. [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES) has their copyright notices and license.
