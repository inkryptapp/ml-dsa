# Release rehearsal, 2026-12-28

**This is a rehearsal. It cannot authorize a release.** It ran the [release procedure](../../releasing.md) and the [first release checklist](../../first-release.md) for `ml-dsa@0.5.0` under `latest`. Nothing was sent to npm, and no workflow, tag, release or setting on GitHub was touched. The version commit exists only in a local clone.

## Result

The checks, the pack and seven desktop browsers passed on one real `0.5.0` tarball. The commands of the checklist and the release scripts then ran in order against a stand-in for npm and GitHub. **That shows the order of the commands and where the procedure stops. It does not show how npm or GitHub behave.**

A release is still blocked by the [open gates](../../first-release.md#gates-before-the-first-public-action), among them the three missing Safari runs below.

The rehearsal found these defects, which the change that adds this record fixes:

- Every real Safari run failed, because Safari asks for touch icons that the [browser procedure](../../browser-testing.md) took for requests by the package. The first Safari file below shows it.
- `git-cliff --bumped-version` suggested `1.0.0` for a breaking 0.x change, and failed without an earlier release.
- Step 6 and the rule for a failed submission did not notice a candidate that someone had approved, because it leaves the list of stages too.
- The checklist did not send the maintainer back to the main checkout for the release run, and its stop rules did not say that only the submission is repeated. Step 2 also went on to the submission after a failed command, because one block held both.

## One tarball through the checks

| Step               | Result                                                                                                                                                                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Version PR         | One-line version change on `86ab3eff692f52ff0ab9d4c13f2235e770dd177e`, squashed to local commit `fb86dc6b1d6aac94d9b3e62dd437ae211d65f158`. The title passed commitlint. No review took place.                                       |
| Pack               | `ml-dsa-0.5.0.tgz`, SHA-256 `81c4f84ff6d36ae671859fe6c53af4ab0ac9507b42fc1aca8664481957ab95b2`. Every step below that takes a tarball used this file.                                                                                |
| `quality`          | Passed on Node.js 26.15.1.                                                                                                                                                                                                           |
| `wasm`             | The rebuilt module equals the committed and the packed bytes, and has the [audited](../../wasm-build.md#build-audit) SHA-256 `ec782fa2475020a3c35eae4669ab58f40416f3864b5468f12072883f33203238`.                                     |
| `test-node-22`     | Node.js 22.24.0: 3,167 passed, 9 skipped (native ML-DSA, which Node.js 22 lacks). All 1,938 vectors passed.                                                                                                                          |
| `test-node-lts`    | Node.js 26.15.1: 3,176 passed, none skipped. All 1,938 vectors passed.                                                                                                                                                               |
| Playwright         | Chromium 160.0.8195.19, Firefox 162.0 and WebKit 27.2, in both test runs.                                                                                                                                                            |
| `gate.ts`          | Accepted the evidence of all four checks for this SHA-256.                                                                                                                                                                           |
| Packed files       | `README.md`, `LICENSE`, `THIRD_PARTY_NOTICES`, `package.json`, `dist/index.js`, `dist/index.d.ts`. The independence notice opens the README and is the npm description. The notices name the pinned revision and hold the MIT terms. |
| Benchmark snapshot | A new build of the benchmarked revision `403d0f1` has the tarball SHA-256 that the README names, `bb7bc6f1…d3e7`, and the same `dist/index.js` as this tarball.                                                                      |

## The one-time sequence, simulated

A script took the commands out of the [checklist](../../first-release.md#one-time-sequence) and of [Releasing](../../releasing.md), filled in the placeholders, ran them in order and checked each result that the documents require. Both tarballs were real: the one above, and `0.5.0-rc.1`, which step 2 packed (SHA-256 `cefbc0a8ac0ec1a5f86caad58203351ce52bac9a012fc104ab6d06abb3272e6b`).

- **npm** was a throwaway program that keeps stages, versions, tags and trust relationships in a file. Its command options and output are modelled on the source of npm 11.21.3. Its rules, such as the 48-hour limit, follow npm's documentation. The `curl` lookups were answered from the same file. The real npm ran only for `npm version` and the local `npm pack`, without a registry.
- **GitHub** was a program that starts the real `confirm.ts`, `stage.ts`, `verify-publication.ts`, `notes.ts` and `announce.ts` when a workflow is dispatched, with the tarball and the check evidence from above. It did not run the checks or pack again. Git was real, with a local remote.
- **Not simulated:** the steps on npmjs.com, 2FA, the provenance entry and the run page.

| Step | Observed                                                                                                                                                                                   |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | Signed in. The name lookup printed `404`.                                                                                                                                                  |
| 2    | The candidate was staged under `next`. Its listed ID, version, tag and downloaded SHA-256 matched.                                                                                         |
| 3    | One owner. One trust relationship, for the right repository, file and environment, that allows only staging.                                                                               |
| 4    | The registry state showed only the candidate. The run staged `0.5.0` under `latest` and recorded its ID.                                                                                   |
| 5    | The list showed both IDs. `verify-stage.ts` refused the candidate's and accepted that of the run. The SHA-256 comparison printed `true`.                                                   |
| 6    | The candidate was rejected by its ID. Only the CI stage was left, `0.5.0-rc.1` was not public, and the CI stage was approved.                                                              |
| 7    | An announcement tried before the approval stopped with `Pending`, without a tag or release. After the approval, the public version matched, and the tag and the release were created once. |

[`first-release.test.ts`](../../../test/release/first-release.test.ts) repeats the part of the scripts in every CI run. It does not run the npm commands of the maintainer.

## Is the pack reproducible?

Yes, for every version tried. A local pack of `86ab3ef` on macOS arm64 is byte-identical to the `release-tarball` artifact of [CI run 52286748520](https://github.com/inkryptapp/ml-dsa/actions/runs/52286748520), which Linux amd64 packed. All five have SHA-256 `31fff10ed22c7e90479b9a599e7673c57b94437d04528ace9c9eb5ebc82bd7a9`.

| Host                | Node.js | npm     |
| ------------------- | ------- | ------- |
| GitHub, Linux amd64 | 26.13.1 | 11.20.0 |
| macOS arm64         | 26.15.1 | 11.21.3 |
| macOS arm64         | 26.13.1 | 11.20.0 |
| macOS arm64         | 24.14.0 | 11.19.1 |
| macOS arm64         | 22.24.0 | 10.9.9  |

This is an observation, not a guarantee for later npm versions. The release therefore still compares the SHA-256 that the browsers tested with the one in the release record.

## Real browsers

**Changed after the rehearsal:** the maintainer decided on the same day that a release needs no run in Safari 17.4. The two Safari 17.4 rows below no longer block a release. Safari on iOS 27.2 [ran later that day](../2026-12-28-ios-safari/README.md). Safari 27.2 was not the current version on either system: Apple released 27.3.1 on 2026-12-21. [Releasing](../../releasing.md#real-browser-evidence) has the current matrix.

**Matrix:** `full`, because this is the first release. **Tarball:** the one above. Every run covers the four contexts, both policies, all three parameter sets, known answers and invalid inputs, as [the procedure](../../browser-testing.md#what-the-procedure-checks) describes. Every context decoded 79,912 WebAssembly bytes. That is below the 8 MiB above which [Chrome refuses synchronous compilation](https://github.com/inkryptapp/ml-dsa/issues/5) on the main thread. The host was macOS 27.2.1 (26B131).

| Required              | Tested                            | Status      | Evidence                                                                                                                                           |
| --------------------- | --------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Safari 17.4, macOS    | –                                 | **Pending** | Needs a Mac or virtual machine with that version                                                                                                   |
| Current Safari, macOS | Safari 27.2                       | Passed      | [Passing run](2026-12-28T12-27-01Z-safari-27-2.json), after [a run that failed](2026-12-28T12-25-52Z-safari-27-2.json) only on the two touch icons |
| Safari 17.4, iOS      | –                                 | **Pending** | Needs Xcode with an iOS 17.4 Simulator runtime                                                                                                     |
| Current Safari, iOS   | –                                 | **Pending** | Needs Xcode with the current iOS Simulator runtime                                                                                                 |
| Chrome 159            | Chrome 159.0.8154.113             | Passed      | [Run](2026-12-28T12-24-29Z-chrome-159-0-8154-113.json)                                                                                             |
| Chrome 158            | Chrome for Testing 158.0.8127.107 | Passed      | [Run](2026-12-28T12-24-37Z-chrome-for-testing-158-0-8127-107.json)                                                                                 |
| Chrome 157            | Chrome for Testing 157.0.8103.78  | Passed      | [Run](2026-12-28T12-24-32Z-chrome-for-testing-157-0-8103-78.json)                                                                                  |
| Firefox 162           | Firefox 162.0.2                   | Passed      | [Run](2026-12-28T12-25-44Z-firefox-162-0-2.json)                                                                                                   |
| Firefox 161           | Firefox 161.0.1                   | Passed      | [Run](2026-12-28T12-25-36Z-firefox-161-0-1.json)                                                                                                   |
| Firefox 160           | Firefox 160.0.1                   | Passed      | [Run](2026-12-28T12-25-27Z-firefox-160-0-1.json)                                                                                                   |

**Desktop majors.** [Chrome's release data](https://versionhistory.googleapis.com/v1/chrome/platforms/mac_arm64/channels/stable/versions/all/releases) shows 159 rolled out to all users on 2026-12-28, and 160 only as an early release for 0.5% of them. [Mozilla's release data](https://product-details.mozilla.org/1.0/firefox_versions.json) names 162.0.2 as the current Firefox and 2027-01-08 as the next release date. Google publishes no older Chrome releases for macOS, so 157 and 158 are [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) builds. Refresh the window at the release.

These runs count for the release only if its tarball has the same SHA-256.

## Failures, simulated

Each case started from a fresh state of the same simulation and followed the [stop rules](../../first-release.md#stop-rules). The failures are the ones the stand-in was told to produce, so npm's real errors can look different. "Submitted" and "approved" are the changes that the stand-in recorded.

| Failure                                                     | Followed rule                                                                                                                                                                                   | Submitted or approved                                         |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Not signed in                                               | Stopped at step 1. Step 2, tried anyway, was refused.                                                                                                                                           | Nothing                                                       |
| No permission to create the package                         | The submission was refused, the list showed no stage, and the registry answered `404` for `0.5.0-rc.1`. Stopped. Once the permission existed, repeating the submission alone worked.            | Nothing until then                                            |
| Packing the candidate failed                                | The checkout could not be created. The commands after it did not run.                                                                                                                           | Nothing                                                       |
| Name taken                                                  | Step 1 printed `200`. Stopped. Step 2, tried anyway, was refused.                                                                                                                               | Nothing                                                       |
| Trust expired after 49 hours                                | The run ended as `uncertain` and nothing was staged. `verify-stage.ts` and the announcement refused that run. The relationship was revoked by its ID and created again, and a fresh run staged. | Nothing by the failed run. One approval, of the fresh stage   |
| Candidate under the wrong tag                               | Seen in step 2. Rejected by its ID, then submitted again under `next`.                                                                                                                          | The candidate twice. No approval                              |
| Unknown third stage                                         | Seen in step 5. Rejected by its ID. The other two stayed as they were.                                                                                                                          | Nothing further. No approval                                  |
| Someone approved the candidate before step 6                | The rejection failed, and the list showed only the CI stage. The registry answered `200` for `0.5.0-rc.1`. Stopped.                                                                             | The candidate, by the simulated mistake. Nothing after it     |
| Submission of the candidate failed, but npm had accepted it | Found in the list, and its downloaded SHA-256 matched.                                                                                                                                          | The candidate once                                            |
| The same, and someone approved the candidate at once        | The list showed no stage, but the registry answered `200` for `0.5.0-rc.1`. Stopped.                                                                                                            | The candidate once, and its approval by the simulated mistake |
| Submission by the run failed, but npm had accepted it       | The run ended as `uncertain`. The stage was found in the list and rejected by its ID, and a fresh run staged.                                                                                   | One approval, of the fresh stage                              |
| Approval failed, but had gone through                       | The version was already public. Continued with the announcement.                                                                                                                                | One approval, not repeated                                    |
| Approval failed and had not gone through                    | The same stage was still pending and the version was not public. Approved again.                                                                                                                | One publication                                               |

The tests in [`test/release`](../../../test/release) cover the failures that the scripts themselves detect.

## Not verified

Only a real release can show these:

- npm's real answers and errors for `npm login`, `npm stage`, `npm owner`, `npm trust` and the first use of a new trust relationship, including which event ends the 2-day limit
- `release.yml` and `announce.yml` on GitHub, OIDC, the signed provenance and the `npm-stage` environment
- the right to create `ml-dsa` on npm, its owners and their 2FA
- the private report from a second account

All of them, and every action on npm and GitHub, stay with the maintainer.
