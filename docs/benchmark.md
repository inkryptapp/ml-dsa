# Browser benchmark

This benchmark measures the time that an application spends in the public API of three ML-DSA libraries, in desktop browsers on one Mac. It also records their size and memory. A person runs it by hand. CI tests the harness without a browser, and no speed threshold applies.

| Library                                                                          | Version         | Implementation                                |
| -------------------------------------------------------------------------------- | --------------- | --------------------------------------------- |
| ml-dsa                                                                           | The local build | mldsa-native in WebAssembly, synchronous      |
| [@noble/post-quantum](https://www.npmjs.com/package/@noble/post-quantum/v/0.8.0) | 0.8.0           | JavaScript, synchronous                       |
| [mldsa-wasm](https://www.npmjs.com/package/mldsa-wasm/v/0.0.4)                   | 0.0.4           | mldsa-native in WebAssembly, returns promises |

## Run it

You need macOS, the development setup from [CONTRIBUTING.md](../CONTRIBUTING.md), network access for `npm pack` and current stable versions of the browsers.

1. Commit your changes. A run from a changed tree cannot be published. Changes in `docs/benchmarks/` do not count.
2. Connect the power supply, close other programs and keep the screen unlocked.
3. Run each browser. Keep its window in front until it closes, which takes about ten minutes.

   ```sh
   pnpm run benchmark run "/Applications/Google Chrome.app"
   pnpm run benchmark run /Applications/Firefox.app
   pnpm run benchmark run /Applications/Safari.app
   ```

   Each command writes `docs/benchmarks/<UTC date>-<browser>.json`, and refuses to start if that file exists. It writes to `.tmp/benchmark/` instead, gives the reason and fails if the run cannot be published. It also fails if an operation failed or gave an incorrect result, but it keeps that run because the failure is a result.

4. Render the tables from the files of one build:

   ```sh
   pnpm run benchmark render docs/benchmarks/<UTC date>-*.json
   ```

   This replaces the `## Benchmarks` section of `README.md`. If there is none, the section goes before `## License` or to the end. If there is no README, the command creates one with the title and the notice about independence. It refuses files from different builds, hosts or settings.

`pnpm run benchmark smoke <application>` does the same as `run` with tiny durations and writes only to `.tmp/benchmark/`. Use it to check a browser, never for figures.

Chrome and Firefox start with a new empty profile and quit at the end. Safari has no option for that, so the page opens in your Safari, with its extensions and settings, and asks to close its own tab.

## What the clock includes

Every operation is pure ML-DSA with hedged signing, through the public API, with the normal validation and cleanup of each library. One operation is in flight at a time. A synchronous call is timed until it returns, and a call that returns a promise until the promise resolves.

| Library             | Timed key generation                                                        | Timed signing                                                                       | Expands the seed in each signature |
| ------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------- |
| ml-dsa              | Draws the seed with `crypto.getRandomValues` and derives the raw public key | Draws the randomness with `crypto.getRandomValues` and signs from the retained seed | **Yes**                            |
| @noble/post-quantum | Draws the seed and returns both keys                                        | Uses the expanded secret key and draws the randomness                               | No                                 |
| mldsa-wasm          | Draws the seed and resolves to key objects                                  | Uses the prepared private key and draws the randomness                              | No                                 |

[scripts/benchmark/adapters.ts](../scripts/benchmark/adapters.ts) holds the exact calls. Check this table against the library sources when you update a dependency.

These steps are outside the clock: creating workers, decoding inputs, preparing keys, signing the signatures that verification uses, exporting results and checking them.

### Cleanup after the call

mldsa-wasm wipes the bytes of a discarded key in a `FinalizationRegistry` callback. The callback needs a turn of the event loop, and a batch never gives it one, because awaiting the library's promises runs only microtasks. The harness therefore pauses between batches, in the same way for every library. The callback runs in these pauses, so the times of mldsa-wasm **exclude** its cost, mostly for key generation. The browser decides when it runs, if at all. ml-dsa and Noble clear their own working memory before the call returns, so their times include that cleanup. They leave the returned seed or secret key to the caller, and the benchmark does not wipe it. Garbage collection can fall inside a batch for every library.

## Workloads

- Key generation for ML-DSA-44, ML-DSA-65 and ML-DSA-87.
- Signing and verification for each set with messages of 32, 130, 1,024, 65,536 and 1,048,575 bytes and an empty context.
- Signing and verification for ML-DSA-87 with the first example of RFC 10073: the 130-byte composite message representative, with the 33-byte algorithm label as the context.

All libraries get the same message, context and key. The messages and the seed are fixed patterns, and the RFC example uses its published seed. They are the same in every run.

## How a run proceeds

1. **Clock.** A worker records the smallest step of `performance.now()` that it sees in 50 ms.
2. **Startup.** Each library gets 20 trials, each in a new worker. The page waits until the worker is ready, then the worker times the import of the library through evaluation and the first ML-DSA-87 key generation, which includes lazy WebAssembly initialization. The total runs from the start of the import to the end of that key generation. The library order moves on by one in each trial.
3. **Repeated operations.** For each workload, the libraries run one after another, each in its own new worker. The order moves on by one for each workload. The worker repeats the operation for at least 1 second of timed operations as a warm-up, then times 30 batches of at least 100 ms each. After each batch, and after every 100 ms of the warm-up, it lets the event loop run for one untimed turn.
4. **Memory.** Each library runs in a new worker, with no other worker on the page. The page is sampled before the worker imports the library and after a warm-up with ML-DSA-87 signatures of the 1,048,575-byte message.

The time per operation of a batch is its elapsed time divided by its completed operations. The tables give the median and the quartiles p25 and p75 of these batch averages, with linear interpolation, and the operations per second as the inverse of the median. These are statistics of batches. They do not show the spread of single operations, which is wide for signing because ML-DSA repeats rejected attempts.

A dagger (†) in the tables marks a workload whose speed changed: its slowest batch took at least twice the time per operation of the fastest batch or of the warm-up. In the run of 2026-12-16 this happened only to Noble in Firefox 162.0.1, in 16 of 35 workloads. Within one worker, its operations became about three times slower at some point and stayed so. The two WebAssembly libraries, which ran before or after it, kept their speed. The cause was not investigated.

### Correctness

Another library checks the results after the timing: Noble checks ml-dsa and mldsa-wasm, which share their C sources, and ml-dsa checks Noble. The check covers these results:

- the last signature of each signing batch
- the last signature of each memory warm-up
- the last key pair of each key generation batch and of each startup trial, with a signature made by its private key
- the signature that a verification workload uses.

During verification, every call must return `true`, including those of the warm-up, and before it an altered signature must be rejected. The other results of a batch are counted but not checked. A trial, workload or memory phase with an incorrect result or an error appears as **failed** in the tables, without figures, and counts as a failure of the run.

### Hidden pages

Browsers slow down hidden pages. The page waits until it is visible before it starts and records what ran whenever it became hidden, also when other windows cover it or the screen locks. Such a run cannot be published. `caffeinate` keeps the display on during a run.

## Bundles and serving

The harness runs `npm pack`, extracts the ml-dsa tarball and bundles it from there, never from `src/`. The two other libraries come from `node_modules`, pinned by `pnpm-lock.yaml`. Rolldown bundles each library with the same settings: minified ES module, target ES2022, with the exports for all three parameter sets. The timed file and the measured file are the same.

A server on the loopback interface serves the files without compression. Each response has `Cache-Control: no-store`, so each trial loads the library again. A new worker starts with fresh module state, but a browser may still reuse resources or compiled code, and the benchmark cannot see whether it does. The `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy` headers isolate the page, which gives it a finer clock and is a condition for `measureUserAgentSpecificMemory()`. `crossOriginIsolated` in the JSON records whether the isolation took effect.

## Limits of each metric

- **Startup.** The import includes the transfer from the local server and says nothing about a real network. Single trials can stall for tens of milliseconds, so compare medians. Compare small differences with the recorded clock step.
- **Repeated operations.** Browsers round the clock. The error of a batch is about one clock step in 100 ms. The figures are for a new worker that runs one operation on one parameter set.
- **npm tarball.** The size of the package alone. Noble also installs `@noble/curves` and `@noble/hashes`, which are not included. The ml-dsa size belongs to the recorded revision, and changes with any packed file, such as the README.
- **Bundle and gzip.** They include the runtime dependencies and the embedded WebAssembly. gzip uses level 9.
- **Raw WebAssembly.** The binary that the library passes to the engine, before its text encoding. The bundle already contains it, so do not add it. Noble has none. Seeing none in another library stops the run.
- **WebAssembly linear memory.** The capacity of the exported memory after the memory warm-up. ml-dsa has a fixed capacity, and mldsa-wasm grows its memory when a message needs it. This is reserved capacity, not use.
- **Page memory.** An estimate by the browser for the page and its workers, including the benchmark and its inputs. Only Chrome provides it. Compare it only within one version of one browser. It does not show the peak use of a library, and it can omit WebAssembly memory: in Chrome 159, it grew by less than the linear memory that the libraries allocated.

An unavailable metric appears as N/A with the reason. The memory table lists only the browsers that can estimate page memory and names the others below it, for which the figures of Chrome are no more than a rough reference. The JSON has the WebAssembly linear memory of every browser.

## JSON layout

[scripts/benchmark/model.ts](../scripts/benchmark/model.ts) defines the layout as the type `Run`. Times are in milliseconds. Libraries have the keys `ml-dsa`, `noble` and `mldsa-wasm`. An unavailable metric is `{ "unavailable": "<reason>" }`.

| Field                                | Content                                                                                                                                                                                                                                                                                         |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schema`                             | `1`                                                                                                                                                                                                                                                                                             |
| `metadata`                           | Start and end time, host, browser, build (Git revision, clean tree, tarball SHA-256), package versions, bundler and gzip options, response headers, settings and input lengths                                                                                                                  |
| `sizes`                              | For each library, `tarballBytes`, `bundleBytes`, `gzipBytes` and `wasmBytes`                                                                                                                                                                                                                    |
| `crossOriginIsolated`, `timerStepMs` | As seen in a worker                                                                                                                                                                                                                                                                             |
| `hiddenDuring`                       | What ran each time the page became hidden                                                                                                                                                                                                                                                       |
| `startup`                            | One entry for each trial, in execution order: `library`, `importMs`, `firstKeygenMs`, `totalMs` and `correct`                                                                                                                                                                                   |
| `warm`                               | One entry for each workload and library, in execution order: `library`, `workload`, `warmup` and `batches`. The warm-up and each batch have `operations` and `elapsedMs`. The warm-up also has `rejected`, the number of verifications that did not return `true`, and each batch has `correct` |
| `memory`                             | One entry for each library: `pageBeforeInitialization`, `pageAfterWarmup` and `wasmLinearCapacity`, in bytes                                                                                                                                                                                    |

A trial, workload or memory phase that failed has `error` in place of its figures. The host description has the processor, memory size, operating system, Node.js version, load average per core and power source. The export contains no user name, host name, serial number or local path.
