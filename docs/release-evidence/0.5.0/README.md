# Release evidence, 0.5.0

**The current Safari was not tested.** The maintainer accepted passing runs of Safari 27.2 on 2026-12-29, as described below. Private vulnerability reporting is on but was not tested, also by a decision of the maintainer.

| Field                      | Value                                                                        |
| -------------------------- | ---------------------------------------------------------------------------- |
| Release commit             | `3df269c4de361cbd812a133f61b1a9c78495fa0e`                                   |
| CI run on `main`           | [52623168488](https://github.com/inkryptapp/ml-dsa/actions/runs/52623168488) |
| `ml-dsa-0.5.0.tgz` SHA-256 | `87bd7d6f2c087318c74c20a1a889baa20e353d0033c79364653e0c90d9431422`           |
| `dist/index.js` SHA-256    | `ac302675321fae08e2f013b72bfcb482465cf1eec364aef4b06b8fd96c0ccb96`           |

## Real browsers

**Matrix:** `full`, because this is the first release. The runs of 2026-12-28 tested the CI tarball of the version pull request, [run 52305047600](https://github.com/inkryptapp/ml-dsa/actions/runs/52305047600). The CI run of the release commit packed a file with the same SHA-256.

| Required              | Tested                            | Status       | Evidence                                                                                                             |
| --------------------- | --------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------- |
| Current Safari, macOS | Safari 27.2                       | **Accepted** | [The run passed](2026-12-28T13-51-58Z-safari-27-2.json), but 27.3.1 was the current version                          |
| Current Safari, iOS   | Safari on iOS 27.2                | **Accepted** | [The run passed](../2026-12-28-ios-safari/README.md) on the same `dist/index.js`, but 27.3.1 was the current version |
| Chrome 159            | Chrome 159.0.8154.113             | Passed       | [Run](2026-12-28T13-51-05Z-chrome-159-0-8154-113.json)                                                               |
| Chrome 158            | Chrome for Testing 158.0.8127.107 | Passed       | [Run](2026-12-28T13-51-07Z-chrome-for-testing-158-0-8127-107.json)                                                   |
| Chrome 157            | Chrome for Testing 157.0.8103.78  | Passed       | [Run](2026-12-28T13-51-29Z-chrome-for-testing-157-0-8103-78.json)                                                    |
| Firefox 162           | Firefox 162.0.2                   | Passed       | [Run](2026-12-28T13-51-33Z-firefox-162-0-2.json)                                                                     |
| Firefox 161           | Firefox 161.0.1                   | Passed       | [Run](2026-12-28T13-51-42Z-firefox-161-0-1.json)                                                                     |
| Firefox 160           | Firefox 160.0.1                   | Passed       | [Run](2026-12-28T13-51-50Z-firefox-160-0-1.json)                                                                     |

**Maintainer decision, 2026-12-29:** the runs of Safari 27.2 on macOS and iOS are enough for 0.5.0. This is an exception to the [matrix](../../releasing.md#real-browser-evidence), which requires the current version. Nobody has run the package in Safari 27.3 or 27.3.1. The exception covers this release only.

Safari 17.4 was not tested. [Releasing](../../releasing.md#real-browser-evidence) says why a release does not need it.

**Browser versions**, read on 2026-12-29:

- [Chrome's release data](https://versionhistory.googleapis.com/v1/chrome/platforms/mac_arm64/channels/stable/versions/all/releases) shows 159 as the stable major, and 160 only as an early release for 0.5% of users.
- [Mozilla's release data](https://product-details.mozilla.org/1.0/firefox_versions.json) names 162.0.2 as the current Firefox and 2027-01-08 as the next release date.
- [Apple's release list](https://support.apple.com/en-us/100100) shows macOS 27.3.1 and iOS 27.3.1, both of 2026-12-21.

## Private vulnerability reporting

**Not tested.** The API reported the setting as on, on 2026-12-29. The maintainer decided on that day to release `0.5.0` without the test report that [`SECURITY.md`](../../../SECURITY.md#for-maintainers-turn-on-private-reporting) asks for. Nobody has confirmed that a report from outside arrives, notifies a maintainer and stays hidden from the public.

## Local candidate on npm

Staged on 2026-12-29 only so that the package has settings. The maintainer rejected it, and `0.5.0-rc.1` never became public.

| Field    | Value                                                                                              |
| -------- | -------------------------------------------------------------------------------------------------- |
| Stage ID | `9c0219be-ae86-4250-ae11-b1aedcef486f`                                                             |
| Version  | `0.5.0-rc.1`, tag `next`                                                                           |
| SHA-256  | `b668b1631c3ffccaa16d75a894bbf310bd49aa31b47a1de9e757503926c01aaa`, also after a download from npm |

## Stage of the release run

| Field      | Value                                                                                                                                         |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Run        | [52628597618](https://github.com/inkryptapp/ml-dsa/actions/runs/52628597618), every job passed                                                |
| Stage ID   | `e0f6d211-3d41-4393-9cc1-1fc05f8891df`                                                                                                        |
| Version    | `0.5.0`, tag `latest`                                                                                                                         |
| SHA-256    | `87bd7d6f2c087318c74c20a1a889baa20e353d0033c79364653e0c90d9431422`, the file that the browsers tested                                         |
| Provenance | [Entry 4637360370](https://search.sigstore.dev/?logIndex=4637360370) names `release.yml` on `refs/heads/main`, the release commit and the run |

`verify-stage.ts` accepted this stage on 2026-12-29.

## Publication

Public since 2026-12-29. The [announcing workflow](https://github.com/inkryptapp/ml-dsa/actions/runs/52632802343) verified the public version and created [`v0.5.0`](https://github.com/inkryptapp/ml-dsa/releases/tag/v0.5.0) at the release commit.

A separate check afterwards found that the public tarball has the SHA-256 above, that `latest` names `0.5.0`, and that no stage is left. `npm audit signatures` verified the registry signature and the attestation of a fresh install. That install signed and verified a message with ML-DSA-87 and rejected a changed signature.
