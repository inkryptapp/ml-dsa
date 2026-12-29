# Release evidence, 0.5.0

**Incomplete.** The rows marked Pending still block the release.

| Field                      | Value                                                                        |
| -------------------------- | ---------------------------------------------------------------------------- |
| Release commit             | `3df269c4de361cbd812a133f61b1a9c78495fa0e`                                   |
| CI run on `main`           | [52623168488](https://github.com/inkryptapp/ml-dsa/actions/runs/52623168488) |
| `ml-dsa-0.5.0.tgz` SHA-256 | `87bd7d6f2c087318c74c20a1a889baa20e353d0033c79364653e0c90d9431422`           |
| `dist/index.js` SHA-256    | `ac302675321fae08e2f013b72bfcb482465cf1eec364aef4b06b8fd96c0ccb96`           |

## Real browsers

**Matrix:** `full`, because this is the first release. The runs of 2026-12-28 tested the CI tarball of the version pull request, [run 52305047600](https://github.com/inkryptapp/ml-dsa/actions/runs/52305047600). The CI run of the release commit packed a file with the same SHA-256.

| Required              | Tested                            | Status      | Evidence                                                                                                             |
| --------------------- | --------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------- |
| Current Safari, macOS | Safari 27.2                       | **Pending** | [The run passed](2026-12-28T13-51-58Z-safari-27-2.json), but 27.3.1 was the current version                          |
| Current Safari, iOS   | Safari on iOS 27.2                | **Pending** | [The run passed](../2026-12-28-ios-safari/README.md) on the same `dist/index.js`, but 27.3.1 was the current version |
| Chrome 159            | Chrome 159.0.8154.113             | Passed      | [Run](2026-12-28T13-51-05Z-chrome-159-0-8154-113.json)                                                               |
| Chrome 158            | Chrome for Testing 158.0.8127.107 | Passed      | [Run](2026-12-28T13-51-07Z-chrome-for-testing-158-0-8127-107.json)                                                   |
| Chrome 157            | Chrome for Testing 157.0.8103.78  | Passed      | [Run](2026-12-28T13-51-29Z-chrome-for-testing-157-0-8103-78.json)                                                    |
| Firefox 162           | Firefox 162.0.2                   | Passed      | [Run](2026-12-28T13-51-33Z-firefox-162-0-2.json)                                                                     |
| Firefox 161           | Firefox 161.0.1                   | Passed      | [Run](2026-12-28T13-51-42Z-firefox-161-0-1.json)                                                                     |
| Firefox 160           | Firefox 160.0.1                   | Passed      | [Run](2026-12-28T13-51-50Z-firefox-160-0-1.json)                                                                     |

Safari 17.4 was not tested. [Releasing](../../releasing.md#real-browser-evidence) says why a release does not need it.

**Browser versions**, read on 2026-12-29:

- [Chrome's release data](https://versionhistory.googleapis.com/v1/chrome/platforms/mac_arm64/channels/stable/versions/all/releases) shows 159 as the stable major, and 160 only as an early release for 0.5% of users.
- [Mozilla's release data](https://product-details.mozilla.org/1.0/firefox_versions.json) names 162.0.2 as the current Firefox and 2027-01-08 as the next release date.
- [Apple's release list](https://support.apple.com/en-us/100100) shows macOS 27.3.1 and iOS 27.3.1, both of 2026-12-21.

## Private vulnerability reporting

**Pending.** The setting is on. No test report was found on 2026-12-29.
