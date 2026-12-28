# Browser contexts and Content Security Policy

This procedure loads the packed ES module in each browser execution context and checks that it works when the Content Security Policy (CSP) permits WebAssembly compilation, and that it fails only at compilation when the policy blocks it. `pnpm test` runs it in Playwright Chromium, Firefox and WebKit. A person runs the same pages in real Safari, Chrome and Firefox before a release.

## What the procedure checks

A local server on `127.0.0.1`, which browsers treat as a secure context, serves the module from the package tarball as `/ml-dsa.js`. Every context imports it with a static `import` from that URL. Nothing else loads the package: there is no import map, bundler or separate WebAssembly file.

| Context          | How the page starts it                                                        |
| ---------------- | ----------------------------------------------------------------------------- |
| Main thread      | A module script, `/main.js`                                                   |
| Dedicated worker | `new Worker("/worker.js?csp=…", { type: "module" })`                          |
| Shared worker    | `new SharedWorker("/worker.js?csp=…", { type: "module" })`                    |
| Service worker   | `navigator.serviceWorker.register("/worker.js?csp=…", { type: "module", … })` |

Two policies differ only in WebAssembly compilation. Both allow same-origin scripts, workers and fetches:

| Policy     | `Content-Security-Policy` header                                              |
| ---------- | ----------------------------------------------------------------------------- |
| Permitting | `script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'` |
| Blocking   | `script-src 'self'; worker-src 'self'; connect-src 'self'`                    |

The page and each worker script get their policy from their own response. The procedure opens two pages. The first page has the permitting policy and its workers the blocking one. The second page swaps them. Each context therefore runs once under each policy, and every result shows that the policy of the page does not decide the outcome in a worker, or the reverse. The server accepts the report of each page once, in this order and only from its own origin. A context that has no report under one of the policies fails the run, so a second tab of the first page cannot stand in for the second page. Such a tab shows that the server refused its report. A tab that closes while it sends a report counts as a page that never reported.

In each context, the probe runs these checks for ML-DSA-44, ML-DSA-65 and ML-DSA-87, in this order. It uses the first pinned ACVP signing case of each set that has a seed, a nonempty context and supplied randomness.

| Check               | Passes under a permitting policy when                          | Passes under a blocking policy when |
| ------------------- | -------------------------------------------------------------- | ----------------------------------- |
| `lengths`           | The four byte lengths match the vector                         | The same                            |
| `short seed`        | `keygen` with a 31-byte seed throws `RangeError`               | The same                            |
| `short signature`   | `verify` with a signature one byte short returns `false`       | The same                            |
| `keygen`            | `keygen` returns the vector's raw public key                   | It throws `CompileError`            |
| `sign`              | `sign` with the vector's randomness returns its raw signature  | It throws `CompileError`            |
| `verify`            | `verify` returns `true` for the vector's signature             | It throws `CompileError`            |
| `invalid signature` | `verify` returns `false` after one signature byte changes      | It throws `CompileError`            |
| `changed context`   | `verify` returns `false` after one ML-DSA context byte changes | It throws `CompileError`            |

Under a blocking policy, the first three checks show that the import, the lengths and the input validation work without WebAssembly. Every later check must throw the `WebAssembly.CompileError` that the package's call to `WebAssembly.Module` threw. Any other error, including another error named `CompileError`, and any returned value, is a failure. `verify` passes only when it returns exactly `true` or `false`.

The probe also records the size of the binary that the package passes to `WebAssembly.Module`. This is the decoded module size. Each context compiles it synchronously, so the main-thread rows show that the browser accepts a binary of this size for synchronous compilation on the main thread.

### Failures that are not a blocked compilation

Before a worker imports the package, the page starts a control worker of the same kind and policy, `/control.js`, which imports only the reply helper. The page reports each context that gives no probe result as one of these failures:

| Failure       | Meaning                                                                                                                                                                                                         |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Startup       | The control worker did not start, did not load its script or did not reply.                                                                                                                                     |
| Import        | The control worker replied, but the worker that imports the package failed to load, its module threw, or the worker did not acknowledge the request within 10 seconds.                                          |
| Communication | The worker acknowledged the request, but then threw an uncaught error, sent no reply within 10 seconds, a reply that cannot be read, or a reply that lacks a field of a probe result, such as the decoded size. |

On the main thread, a module that does not load or throws is an import failure. Firefox sends no error event for a dedicated or shared worker whose module does not link, and WebKit sends none for a shared worker whose module throws. The page reports those import failures after 10 seconds. None of these failures counts as passing evidence for either policy.

The server records every request. A request for any file other than the pages, the scripts of the procedure, `/ml-dsa.js` and the icons that browsers request on their own fails the run. The server cannot see a request to another origin, so `connect-src 'self'` blocks those. Each context records its Content Security Policy violations from before the package loads. A worker stops 100 ms after its checks, when it replies. The main thread keeps recording until the page posts its report. Every violation fails the run, with one exception: under the blocking policy, Chromium and Firefox report each refused compilation as `script-src wasm-eval`. Together this shows that the package fetches no separate WebAssembly file from any origin. All three Playwright engines report a fetch from another origin in every context.

Playwright WebKit reports fewer violations. It reports none for a refused compilation, in any context. Its main thread reports `script-src eval` for `eval`, but its workers do not. The WebKit and Safari worker rows are therefore weaker evidence about `eval` than the other rows. A refused compilation still has to throw the `WebAssembly.CompileError`, which every engine checks.

The `connect-src` directive is part of the test, not a requirement of the package. Applications need only the directives in the [README](../README.md#content-security-policy).

A service worker rejects a module graph with top-level `await` in Chromium and Firefox, so the service worker rows in those browsers show that the package has none. Firefox never settles such a registration, so the page reports the import failure only after its 10-second deadline. Playwright WebKit accepts top-level `await` in a service worker, so WebKit and Safari rows give no evidence about it.

## Automated runs

`pnpm test` runs the procedure in Playwright Chromium, Firefox and WebKit. Install the engines once, and again after each Playwright update:

```sh
pnpm exec playwright install --only-shell chromium firefox webkit
```

On Linux, add `--with-deps`. CI does this in `.github/workflows/checks.yml`.

| File                                                                                   | What it tests                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [test/browser/chromium.test.ts](../test/browser/chromium.test.ts), `firefox`, `webkit` | Each context under each policy in one engine, and the requests                                                                                                                                                                                                                                                                                                                                                                |
| [test/browser/faults.test.ts](../test/browser/faults.test.ts)                          | In Chromium: a package that throws or does not link, a worker that does not start, replies that are not probe results or that JSON cannot show, top-level `await`, a fetch from another origin, keys that are not a `Uint8Array` or lack a byte, `verify` results other than booleans, an error named `CompileError` that WebAssembly did not throw, an operation that throws `undefined`, and a second tab of the first page |
| [test/browser/report.test.ts](../test/browser/report.test.ts)                          | How reports are judged and summarized, including a page that never reported                                                                                                                                                                                                                                                                                                                                                   |
| [test/browser/server.test.ts](../test/browser/server.test.ts)                          | Which reports the server accepts, and that it stops when the browser fails to open or close                                                                                                                                                                                                                                                                                                                                   |
| [test/browser/browsers.test.ts](../test/browser/browsers.test.ts)                      | On macOS, which applications the real-browser command accepts and how it labels them                                                                                                                                                                                                                                                                                                                                          |
| [test/browser/procedure.test.ts](../test/browser/procedure.test.ts)                    | The real-browser command, with Playwright Chromium in place of the person who opens the page                                                                                                                                                                                                                                                                                                                                  |

The engine tests print one line for each context and policy, with the engine and its version, for example `Playwright webkit 27.2`. A failure names the context, policy, parameter set and check. If your Vitest reporter hides this output, add `--reporter=default`.

## Real browsers

Playwright WebKit is not Safari, and the Playwright builds of Chromium and Firefox are not the released browsers. Before a release, run the procedure in the browsers that the release requires. [Releasing](releasing.md#real-browser-evidence) says which browsers a release requires, which tarball to test and where the evidence goes. The [rehearsal record](release-evidence/2026-12-28-rehearsal/README.md#real-browsers) names the sources for the current versions.

You need macOS, the development setup from [CONTRIBUTING.md](../CONTRIBUTING.md) and the browsers to test.

1. Get the tarball to test. For a release, use [the tarball of the release commit](releasing.md#real-browser-evidence). Without `--tarball`, the command builds and packs the working tree, and records the Git revision and whether the tree was clean.
2. Run each desktop browser. Pass the path of its application:

   ```sh
   node scripts/browser/main.ts "/Applications/Google Chrome.app" --tarball ml-dsa-0.5.0.tgz
   node scripts/browser/main.ts /Applications/Firefox.app --tarball ml-dsa-0.5.0.tgz
   node scripts/browser/main.ts /Applications/Safari.app --tarball ml-dsa-0.5.0.tgz
   ```

   Chrome and Firefox start with a new empty profile in a temporary directory of that run, and quit at the end. The run then removes that directory and nothing else. An application whose executable is missing or cannot run fails before the directory exists. A browser that does not ask for the page within 60 seconds fails the run. Safari has no option for that, so the pages open in a tab of your Safari, with its settings and extensions. Close the tab when it says that it is done. To test an older major version of Firefox, install it from the [Mozilla release archive](https://ftp.mozilla.org/pub/firefox/releases/) in another location and pass that path. Google publishes no archive of older Chrome releases for macOS. For an older Chrome major, download that version of [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) and pass the path of `Google Chrome for Testing.app`. It also starts with a new empty profile. Its evidence is labelled `Chrome for Testing <version>`, because it is a separate build without automatic updates, not the Google Chrome that users install. Safari comes with macOS, so Safari 17.4 needs a Mac or virtual machine with that version.

3. Run Safari on iOS in the iOS Simulator. `.github/workflows/ios-safari.yml` does this on a GitHub runner, as [Releasing](releasing.md#real-browser-evidence) describes. To do it on your own Mac, you need Xcode. The Simulator reaches the server on `127.0.0.1`. A physical device cannot reach it as a secure context. Install a Simulator runtime for each iOS version to test, boot a device, and start the server with a label that names the browser:

   ```sh
   node scripts/browser/main.ts --serve "Safari on iOS 18.2 Simulator" --tarball ml-dsa-0.5.0.tgz
   ```

   The command prints a URL. Open it in the booted device:

   ```sh
   xcrun simctl openurl booted "<URL>"
   ```

   `--serve` works with any browser on the same machine. The server waits for the first request without a time limit. After that, it stops waiting if no request arrives for 60 seconds. The label is all that the evidence says about the browser, apart from its user agent, so make it exact.

Each command takes a few seconds once the browser is open. It prints the same lines as the automated tests and writes `.tmp/browser/<UTC start time>-<label>.json`, for example `2026-12-17T19-44-38Z-safari-26-2.json`. It never overwrites a file. If the run stops waiting, for example because a page never reported, the file still holds the reports that arrived, the contexts that were not reported and the reason that the run stopped. Use `--out <directory>` to write elsewhere. It exits with status 1 if any check failed.

With an application path, the command accepts only Google Chrome, Chrome for Testing, Firefox and Safari, and labels the evidence with the name and version from the application bundle. Playwright's builds are refused. With `--serve`, the label and user agent are the only record of the browser, so check that they name the browser that you tested. Keep the JSON files in `docs/release-evidence/<version>/`, as [Releasing](releasing.md#real-browser-evidence) describes. Each file holds:

- the label, such as `Safari 26.2`, and the user agent of the browser
- the macOS version and build of the host
- the tarball name and SHA-256, and the Git revision when the command packed the working tree
- `wasmBytes`, the decoded module size that the contexts reported
- `problems`, which is empty for a passing run
- the full report of each page and every request
