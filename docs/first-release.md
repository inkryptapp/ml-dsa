# First release checklist

This checklist takes `ml-dsa` from an unregistered npm name to a public, verified `0.5.0`. It covers only what happens once: the npm name, the local candidate and the first trust relationship. Every later release starts with [Releasing](releasing.md), which this checklist links to for the steps that both share.

A maintainer does every step that changes npm or GitHub. The [rehearsal of 2026-12-28](release-evidence/2026-12-28-rehearsal/README.md) ran the commands below against a stand-in for npm and GitHub, which shows their order and the stop decisions but not how npm behaves. A rehearsal cannot authorize a release.

## Gates before the first public action

Do not start the [one-time sequence](#one-time-sequence) while a gate is open. Missing evidence blocks the release. The state is that of 2026-12-28.

| Gate                                                                                                                                                                                                                                                                        | State                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Version PR** sets `0.5.0` and updates two README sections, which ship in the tarball: [Status](../README.md#status), and [Install](../README.md#install), which must say `npm install ml-dsa` and that this needs `0.5.0` on npm. It must merge before the evidence runs. | **Blocking.** Open as [#73](https://github.com/inkryptapp/ml-dsa/pull/73), not merged.                                                                                                                                                                                                                                                        |
| **Automated checks** passed on `main` at the release commit.                                                                                                                                                                                                                | **Blocking.** Needs the release commit. Passed for the rehearsal tarball.                                                                                                                                                                                                                                                                     |
| **Build audit** covers the module in the tarball.                                                                                                                                                                                                                           | Verified for module SHA-256 `ec782fa2…3238`. The `wasm` check fails if the module changes. See the [build audit](wasm-build.md#build-audit).                                                                                                                                                                                                  |
| **Packed documents**: `README.md`, `LICENSE` and `THIRD_PARTY_NOTICES`.                                                                                                                                                                                                     | Verified for the rehearsal tarball. Read the README again after the version PR.                                                                                                                                                                                                                                                               |
| **Benchmark snapshot** describes the executable bytes that ship.                                                                                                                                                                                                            | Verified. The benchmarked revision builds the same `dist/index.js`.                                                                                                                                                                                                                                                                           |
| **Real browsers**: the [full matrix](releasing.md#real-browser-evidence) on the release tarball.                                                                                                                                                                            | **Blocking.** The desktop browsers must run on the release tarball. Those of the rehearsal count only if it has the same SHA-256, and the README change prevents that. For Safari on iOS, the [runs of 2026-12-28](release-evidence/2026-12-28-ios-safari/README.md) count if `dist/index.js` is byte-identical. It is in the tarball of #73. |
| **Private vulnerability reporting** is on and tested, as [`SECURITY.md`](../SECURITY.md#for-maintainers-turn-on-private-reporting) describes. Merge any change to `SECURITY.md` before the version PR, because `main` is frozen from then on.                               | **Blocking.** The setting is on. The test report from an account without access is not recorded.                                                                                                                                                                                                                                              |
| **npm account**: the maintainer who creates the package has 2FA and will own it.                                                                                                                                                                                            | **Maintainer action.** Not checked.                                                                                                                                                                                                                                                                                                           |
| **npm name**: `ml-dsa` is free, and this account may create it.                                                                                                                                                                                                             | **Maintainer action.** `npm view ml-dsa` returned `E404` on 2026-12-28. That shows no public package. It does not show a right to the name, because npm also applies its [name rules][names].                                                                                                                                                 |
| **GitHub settings**: the `npm-stage` environment allows only `main`, and the ruleset of `main` requires the checks.                                                                                                                                                         | Verified through the API. The repository and the environment hold no Actions secrets.                                                                                                                                                                                                                                                         |

[names]: https://docs.npmjs.com/package-name-guidelines

## Prepare the exact tarball

The candidate must wait until the exact `0.5.0` tarball passed, but the release run stages its own pack of the release commit. This order closes the gap:

1. Merge the version PR. The CI run of that commit on `main` packs `ml-dsa-0.5.0.tgz` and runs every automated check on it.
2. Collect the real-browser evidence on that tarball, as [Real-browser evidence](releasing.md#real-browser-evidence) describes, with its exception for Safari on iOS. Record its SHA-256.
3. The release run packs the same commit again. The pack is [reproducible](release-evidence/2026-12-28-rehearsal/README.md#is-the-pack-reproducible), so the SHA-256 must be the same. If it is not, the browsers tested another file: reject the stage.

Merge nothing else into `main` until `0.5.0` is public. If `main` moves, the release commit is no longer its head, and neither the first run nor a retry can start. The one exception is a fix that a retry needs, as [Retry](releasing.md#retry) describes.

## One-time sequence

Start only for an imminent release, with every gate closed. Use Node.js and npm versions that meet the [requirements](releasing.md#requirements). Give every npm command `--registry=https://registry.npmjs.org/`, also in the stop rules, so that an npm configuration with a mirror cannot redirect it.

### 1. Check the name and the account again

```sh
npm login --registry=https://registry.npmjs.org/
npm whoami --registry=https://registry.npmjs.org/
curl -s -o /dev/null -w '%{http_code}\n' https://registry.npmjs.org/ml-dsa
```

`curl` must print `404`: npm has no package of that name. On npmjs.com, confirm that the account has 2FA.

### 2. Stage the local candidate

**This is the first public action.** npm creates a public placeholder, `ml-dsa@0.0.0-stage`, for a package that does not exist. The candidate itself [stays private][staged] until someone approves it. **Never approve it.** It has no build provenance and exists only so that the package has settings.

Pack it in a separate checkout of the release commit:

```sh
git worktree add --detach ../ml-dsa-rc <release commit SHA> &&
  cd ../ml-dsa-rc &&
  pnpm install --frozen-lockfile --ignore-scripts &&
  npm version 0.5.0-rc.1 --no-git-tag-version &&
  node scripts/package/build.ts &&
  npm pack --ignore-scripts &&
  shasum -a 256 ml-dsa-0.5.0-rc.1.tgz
```

Continue only if it ends with the SHA-256. Then stage that file:

```sh
npm stage publish ./ml-dsa-0.5.0-rc.1.tgz --access public --tag next --json --registry=https://registry.npmjs.org/
```

Record the `stageId` from the output as the **candidate ID**, with the SHA-256. Do not commit or push the `0.5.0-rc.1` version. Then compare the ID, version `0.5.0-rc.1`, tag `next` and SHA-256 with what npm holds. `npm stage download` prints the name of the file that it writes:

```sh
npm stage list ml-dsa --prefer-online --offline=false --registry=https://registry.npmjs.org/
npm stage view <candidate ID> --registry=https://registry.npmjs.org/
npm stage download <candidate ID> --no-json --registry=https://registry.npmjs.org/
shasum -a 256 <downloaded file>
```

### 3. Restrict the package and create the trust relationship

1. List the owners with `npm owner ls ml-dsa --registry=https://registry.npmjs.org/`. Every owner must be expected and have 2FA.
2. Set **Publishing access** and delete tokens as [Requirements](releasing.md#requirements) describes.
3. Create the trusted publisher with the `npm trust github` command in [Requirements](releasing.md#requirements). Write down the time.
4. Run `npm trust list ml-dsa --registry=https://registry.npmjs.org/`. It must show one relationship, for `inkryptapp/ml-dsa`, `release.yml` and `npm-stage`. On npmjs.com, confirm that it allows neither `npm publish` nor `npm dist-tag`. npm [does not check these values][trust] when it saves them.

The relationship [expires][expiry] unless its first publish succeeds within 2 days. npm does not say whether a stage alone counts, so plan the approval inside the 48 hours too.

### 4. Run the release workflow

Go back to your main checkout. Do the **Registry state** check in [Prepare the evidence](releasing.md#prepare-the-evidence). The list must show exactly one stage, the candidate. If it shows none, follow the [stop rules](#stop-rules). Then [dispatch the release](releasing.md#dispatch-the-release) with `version=0.5.0` and `browser-matrix=full`.

The run stages `0.5.0` under `latest`. Take the **CI stage ID** from the release record, not from a list on npm.

### 5. Tell the two stages apart

Run the `npm stage list` command of step 2 again. It must show exactly these two:

|              | Local candidate  | CI stage                         |
| ------------ | ---------------- | -------------------------------- |
| Source of ID | Output of step 2 | `stage.id` in the release record |
| Version      | `0.5.0-rc.1`     | `0.5.0`                          |
| Dist-tag     | `next`           | `latest`                         |
| SHA-256      | From step 2      | `tarball.sha256` in the record   |
| Provenance   | None             | Entry named in the record        |
| What to do   | **Reject**       | Verify, then approve             |

Complete steps 1 to 5 of [Verify the stage](releasing.md#verify-the-stage) with the CI stage ID. `verify-stage.ts` refuses the candidate ID, because the run did not stage it.

### 6. Reject the candidate, then approve the CI stage

One authorized maintainer may do both. Both ask for 2FA. Handle one ID at a time, not a batch on npmjs.com.

```sh
npm stage reject <candidate ID> --registry=https://registry.npmjs.org/
npm stage list ml-dsa --prefer-online --offline=false --registry=https://registry.npmjs.org/
curl -s -o /dev/null -w '%{http_code}\n' https://registry.npmjs.org/ml-dsa/0.5.0-rc.1
```

Continue only when the rejection succeeded, the list shows the CI stage ID and nothing else, and `curl` prints `404`. The list alone is not enough, because an approved candidate leaves it too. Then approve the CI stage:

```sh
npm stage approve <CI stage ID> --registry=https://registry.npmjs.org/
```

### 7. Verify, then announce

[Verify the publication and announce it](releasing.md#verify-the-publication-and-announce-it). No Git tag or GitHub Release may exist before that workflow has verified the public version. Do not create either by hand before that.

Afterwards, remove the `ml-dsa-rc` worktree, and update the sentence in `SECURITY.md` that says no version is on npm.

## Stop rules

The [stop rules for every release](releasing.md#stop-rules) apply from the first step, and they say which changes need a new maintainer decision. These rules cover only the first release:

| Problem                                                               | What to do                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The name is taken, or npm refuses it.                                 | Stop the release. Submit nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `npm stage publish` of the candidate fails or prints no ID.           | npm may still hold it. Run the `npm stage list` command of step 2 before anything else. If it shows `0.5.0-rc.1`, take that ID and complete the checks of step 2. Continue only if the downloaded SHA-256 is that of your file. If it shows no stage, run the `curl` command of step 6. `200` means that the candidate was approved by mistake. If it prints `404` and the cause is resolved, repeat only the `npm stage publish` command, in the same `ml-dsa-rc` checkout. |
| The candidate has another version, tag or SHA-256 than you submitted. | A tag [cannot change][stage]. Reject the candidate by its ID and find the cause. Then repeat only the `npm stage publish` command.                                                                                                                                                                                                                                                                                                                                           |
| The release run ends as `uncertain` or `inconsistent`.                | Follow [Retry](releasing.md#retry) for the stage of the run. Leave the candidate pending.                                                                                                                                                                                                                                                                                                                                                                                    |
| The candidate is missing from the list before you reject it.          | Do not dispatch or approve anything. Run the `curl` command of step 6. `200` means that the candidate was approved by mistake. If it prints `404`, find out from every maintainer who rejected it. Continue without the candidate only when that is clear and `curl` still prints `404`.                                                                                                                                                                                     |
| The rejection of the candidate fails.                                 | Do not approve the CI stage yet. If the list still shows the candidate, reject it again. If the list does not show it and `curl` prints `200`, it was approved by mistake. If `curl` prints `404`, continue only after every maintainer has confirmed that they did not approve it, and `curl` still prints `404` after that.                                                                                                                                                |
| **The candidate was approved by mistake.**                            | `0.5.0-rc.1` is then public without provenance. Approve nothing else. Decide with the maintainers how to continue.                                                                                                                                                                                                                                                                                                                                                           |

[staged]: https://docs.npmjs.com/staged-publishing
[stage]: https://docs.npmjs.com/cli/v11/commands/npm-stage#tag-behavior
[trust]: https://docs.npmjs.com/trusted-publishers#troubleshooting
[expiry]: https://docs.npmjs.com/trusted-publishers#trusted-publisher-configuration-expiry
