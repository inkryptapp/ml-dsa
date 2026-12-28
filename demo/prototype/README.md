# Demo page prototype

**Throwaway code. Do not merge it.** It answers two planning questions for [Plan the ml-dsa demo page](https://github.com/inkryptapp/ml-dsa/issues/75): how the page could look and whether RFC 10073 composites work with this package and the browser's WebCrypto.

Open [variants/a/index.html](variants/a/index.html) in a browser. It needs no server. The page shows `npm install ml-dsa`, which works only after the first npm release.

| Path                | Content                                                                                            |
| ------------------- | -------------------------------------------------------------------------------------------------- |
| `variants/a/`       | The guided page that the maintainer chose from six designs. The other five are not in this branch. |
| `core/composite.ts` | The three RFC 10073 composites: ML-DSA from `src/`, ECDSA and hashes from WebCrypto                |
| `core/demo.ts`      | The functions that the page calls, including the measurement                                       |
| `core/vectors.json` | Test cases from RFC 10073 Appendix E, extracted by `core/extract-vectors.py`                       |
| `core.js`           | Generated from `core/`                                                                             |

After `pnpm install`, check the core and rebuild `core.js`:

```sh
node demo/prototype/core/check.ts
node demo/prototype/core/build.ts
```

`check.ts` verifies the published examples, rejects damaged input and compares fresh signatures with Node.js's OpenSSL. The code has not been audited and was not tried in real Safari. Do not use its keys for anything real.
