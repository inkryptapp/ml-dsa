# Safari on iOS, 2026-12-28

Real-browser runs in Safari on iOS 27.2 for the first release. The current version that day was already 27.3.1, which this record first overlooked. **They tested the executable code of the release, not its tarball.** The maintainer accepted that on 2026-12-29, as [Releasing](../../releasing.md#real-browser-evidence) describes.

## What was tested

| Field                     | Value                                                                                                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tarball                   | `ml-dsa-0.0.0.tgz`, SHA-256 `31fff10ed22c7e90479b9a599e7673c57b94437d04528ace9c9eb5ebc82bd7a9`                                                                                 |
| `dist/index.js` in it     | SHA-256 `ac302675321fae08e2f013b72bfcb482465cf1eec364aef4b06b8fd96c0ccb96`                                                                                                     |
| Same tarball from `main`  | `release-tarball` of [CI run 52304687157](https://github.com/inkryptapp/ml-dsa/actions/runs/52304687157), commit `891a874`                                                     |
| Where the runs took place | iOS 27.2 Simulator on a GitHub `xcode-27` runner, in [run 52332354884](https://github.com/inkryptapp/ml-dsa/actions/runs/52332354884), attempt 2                               |
| Revision in the JSON      | `bbcbcf6`, a deleted branch that added only workflows and documents to `891a874`. It packed its own checkout, and the SHA-256 shows that the result is the same file as above. |

`dist/index.js` holds all JavaScript of the package and the embedded WebAssembly module.

## Results

Every run covers what [the procedure](../../browser-testing.md#what-the-procedure-checks) describes.

| Device     | Run                                                                        | Result                                                                                                           |
| ---------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| iPhone 17e | [First](2026-12-28T16-35-13Z-safari-on-ios-27-2-simulator-iphone-17e.json) | Passed                                                                                                           |
| iPhone 17  | [First](2026-12-28T16-31-01Z-safari-on-ios-27-2-simulator-iphone-17.json)  | **Failed.** The service workers of both pages did not register within 10 seconds. The other six contexts passed. |
| iPhone 17  | [Second](2026-12-28T16-35-00Z-safari-on-ios-27-2-simulator-iphone-17.json) | Passed, 4 minutes later in the same Simulator                                                                    |

The failed run probably shows the runner and not the package. The one-minute load average on its 3 CPUs was above 550, and the same file passed later. This was not investigated further.

## Runs without a result

Other attempts on the same runner image tested nothing in Safari on iOS, because the package page never finished loading, Safari ran no page at all, or GitHub assigned no runner. [Pull request #74](https://github.com/inkryptapp/ml-dsa/pull/74) lists them. The image has a known fault: a booted Simulator overloads the runner ([runner-images#15553](https://github.com/actions/runner-images/issues/15553)). For that reason the repository has no workflow for these runs.
