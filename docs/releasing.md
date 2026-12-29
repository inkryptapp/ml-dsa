# Releasing

This procedure takes a reviewed commit on `main` to a public npm version, a Git tag and a GitHub Release. A maintainer approves the version with npm two-factor authentication (2FA). The release workflow, [`.github/workflows/release.yml`](../.github/workflows/release.yml), builds one tarball, tests that file and submits the same file with `npm stage publish`. The workflow cannot publish, approve, change dist-tags, create tags or use an npm token.

After the approval, the announcing workflow, [`.github/workflows/announce.yml`](../.github/workflows/announce.yml), verifies the public version against the record of the release run. Only then does it create the tag and the GitHub Release. It cannot publish to npm.

## Who does what

| Actor                      | Can do                                                                                              | Cannot do                                                                    |
| -------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Release workflow           | Build, test and stage the tarball through GitHub Actions OpenID Connect (OIDC). Record the release. | Publish, approve, reject, change dist-tags, create tags or use an npm token. |
| Announcing workflow        | Verify the public version. Tag the recorded commit and create the GitHub Release.                   | Publish or stage on npm, move a tag or change a published release.           |
| npm maintainer with 2FA    | Inspect, download, approve and reject stages by ID. Configure the trusted publisher.                | Approve without the checks in [Verify the stage](#verify-the-stage).         |
| GitHub repository settings | Hold the workflow file on `main`. Limit the `npm-stage` environment to `main`.                      | Promote an npm stage. A GitHub environment review is not an npm approval.    |

## Requirements

- **Tooling.** Staged publishing needs npm 11.15.0 or later on Node.js 22.14.0 or later ([npm: staged publishing](https://docs.npmjs.com/staged-publishing)). The `confirm` and `stage` jobs also require Node.js to satisfy the `engines.node` range of the npm CLI that runs, and stop otherwise. Both use the npm bundled with the current Node.js LTS release. To run the scripts in `scripts/release` yourself, use Node.js 22.18.0 or later: earlier 22.x releases do not run TypeScript files directly.
- **npm authority.** Audit the npm owners of `ml-dsa` separately from the GitHub collaborators. Every owner has 2FA enabled. Under the package's **Publishing access**, select **Require two-factor authentication and disallow tokens** ([npm: trusted publishers](https://docs.npmjs.com/trusted-publishers)). Delete granular access tokens that bypass 2FA. Do not create an npm token for CI.
- **GitHub environment.** Create the environment `npm-stage` in the repository settings. Under **Deployment branches and tags**, allow the `main` branch only. Add no required reviewers: approval happens on npm. An npm trust relationship names the repository, the workflow file and the environment, but not the branch. The environment stops a `release.yml` edited on another branch from staging through the trust relationship.
- **Trusted publisher.** Configure one GitHub Actions trusted publisher that allows `npm stage publish` only. With npm 11.15.0 or later, the command is:

  ```sh
  npm trust github ml-dsa --repo inkryptapp/ml-dsa --file release.yml --env npm-stage --allow-stage-publish --registry=https://registry.npmjs.org/
  ```

  Do not pass `--allow-publish`, and grant no other permission to the relationship. A new trust relationship must complete its first successful publish within 2 days, so create it just before a release and recreate it if it expires ([npm: trusted publishers](https://docs.npmjs.com/trusted-publishers)).

- **First-time trust creation** is a separate maintainer action from a local npm session. `npm trust github` needs the package to exist on npm, so a new name first goes through the [first release checklist](first-release.md). The workflow never does either, and this procedure assumes that both are complete.

## Choose the version

[git-cliff](https://git-cliff.org) suggests the next version from the commits since the last release tag. Treat it as guidance:

```sh
pnpm exec git-cliff --config cliff.toml --bumped-version
```

- **0.x:** a breaking change requires at least a minor bump, such as 0.5.0 to 0.6.0. A new feature is a minor bump and a fix is a patch bump.
- **1.0.0** is a maintainer's decision, and git-cliff never suggests it. It requires all of the following:
  - A real consumer has integrated the published package.
  - Every problem with correctness or API stability that the integration uncovered is resolved.
  - The maintainer judges that the API is stable.
- **From 1.0.0**, a breaking change requires a major bump.

## Prepare the evidence

Collect these before the dispatch. The workflow refuses to start without them.

1. **Version PR.** Merge a dedicated version PR that changes `version` in `package.json` to [the version you chose](#choose-the-version). Record the merge commit SHA. This is the reviewed release commit.
2. **Build audit.** An `https` URL of the build audit that applies to this commit, such as a permalink to [`wasm-build.md`](wasm-build.md) at the release commit.
3. **Real-browser evidence.** An `https` URL of the evidence record and the matrix it covers. See [Real-browser evidence](#real-browser-evidence).

4. **Registry state.** With your own npm session, run:

   ```sh
   npm stage list ml-dsa --prefer-online --offline=false --registry=https://registry.npmjs.org/
   npm view ml-dsa@<version> version --prefer-online --offline=false --registry=https://registry.npmjs.org/
   ```

   The first command lists every pending stage with its ID, version and dist-tag. Continue only when it succeeds and shows no stage of `<version>`. The second must fail with `E404`: if it prints the version, the version is already public, and any other error leaves the state unknown. npm also refuses a version that is already staged or published ([npm stage](https://docs.npmjs.com/cli/v11/commands/npm-stage)).

### Real-browser evidence

Use the first matrix whose condition applies. If you cannot tell whether a change is a `full` trigger, it is one.

| Matrix           | Use when                                                                                                                                                                                                                                                                      | Browsers                                                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `full`           | First release, or a change to the browser floors, required JavaScript or WebAssembly features, the WASM toolchain or build configuration, module loading, initialization, worker support or CSP requirements. Also after a known compatibility regression of uncertain scope. | Current stable Safari on macOS and iOS, and the latest three stable desktop majors of Chrome and of Firefox |
| `current-stable` | The shipped JavaScript or embedded WASM bytes changed.                                                                                                                                                                                                                        | Current stable Safari on macOS and iOS, and current stable desktop Chrome and Firefox                       |
| `reuse`          | The executable bytes and the runtime requirements are unchanged. A new browser version alone does not need a new run.                                                                                                                                                         | None                                                                                                        |

**For `full` and `current-stable`**, test the tarball that the CI run of the release commit on `main` packed. The release run packs the commit again, and [the pack is reproducible](release-evidence/2026-12-28-rehearsal/README.md#is-the-pack-reproducible):

```sh
run=$(gh run list --repo inkryptapp/ml-dsa --workflow ci.yml --branch main --event push \
  --commit <release commit SHA> --status success --json databaseId --jq '.[0].databaseId')
gh run download "$run" --repo inkryptapp/ml-dsa --name release-tarball --dir candidate
shasum -a 256 candidate/ml-dsa-<version>.tgz
```

The package supports Safari 17.4 and later, but a release does not need a run in Safari 17.4. The maintainer decided this on 2026-12-28, in place of the matrix in [issue #21](https://github.com/inkryptapp/ml-dsa/issues/21). The record of each release says that Safari 17.4 was not tested.

Run [the procedure](browser-testing.md#real-browsers) on that file in each browser.

**Safari on iOS may have run on an earlier tarball** that a CI run on `main` packed, if `dist/index.js` is byte-identical in both. The maintainer decided this on 2026-12-29, because the Simulator needs Xcode and does not run reliably on GitHub's runners. The [runs of 2026-12-28](release-evidence/2026-12-28-ios-safari/README.md) are the first ones used this way. The version of iOS must still be the current one. Link to the record of those runs from the record of the release, and give the SHA-256 of `dist/index.js`:

```sh
tar -xOf candidate/ml-dsa-<version>.tgz package/dist/index.js | shasum -a 256
```

Write a record like that of [the rehearsal](release-evidence/2026-12-28-rehearsal/README.md#real-browsers) in `docs/release-evidence/<version>/`, with the JSON files, the reason for the matrix and the source of the browser versions. List every required browser. One that did not run or did not pass stays visible as pending and blocks the release.

**For `reuse`**, `dist/index.js` must be byte-identical in the new tarball and in the tarball that the browsers tested. The URL names the record of the runs themselves, not a release that reused them.

Push the record on a branch, and give the URL of the file at that commit. Merge the branch only after the version is public. Until then the release commit must stay the head of `main`, because a failed or uncertain submission needs a fresh dispatch at that commit. The one exception is a fix that a [retry](#retry) needs.

## Dispatch the release

Dispatch on `main` while `main` is still at the reviewed release commit:

```sh
gh workflow run release.yml --repo inkryptapp/ml-dsa --ref main \
  -f release-sha=<reviewed commit SHA> \
  -f version=<version> \
  -f build-audit=<build audit URL> \
  -f browser-evidence=<real-browser evidence URL> \
  -f browser-matrix=<full|current-stable|reuse> \
  -f registry-checked=true
```

The run SHA is the head of `main` at the dispatch. Every job checks out that SHA, so commits that land on `main` during the run change nothing. If `main` moved before the dispatch, the run stops at the first step. Do not dispatch from another branch.

| Job       | What it does                                                                                                                                                                                                                                                                                             |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `confirm` | Confirms a dispatch of `release.yml` on `main`, a run SHA equal to `release-sha`, a first run attempt, the version in `package.json`, the evidence inputs and the Node.js and npm versions.                                                                                                              |
| `checks`  | Runs [`.github/workflows/checks.yml`](../.github/workflows/checks.yml), the same checks that every pull request passes. Its `pack` job builds and packs the tarball once and uploads it with its SHA-256. The `quality`, `wasm` and `test` jobs then check the source and that tarball.                  |
| `stage`   | Runs only if `confirm` and every job of `checks` passed, in the `npm-stage` environment. Has only `contents: read` and `id-token: write`. Rechecks everything in [Stop rules](#stop-rules), then runs `npm stage publish <tarball> --access public --provenance --tag latest --json` on the tested file. |

[CONTRIBUTING.md](../CONTRIBUTING.md#continuous-integration) describes the jobs of `checks` and what each one must prove before it writes its evidence. The `test` jobs reconcile their results with all 1,938 pinned vectors and require the browser tests of all three Playwright engines. The `stage` job judges the evidence with the same rules as the merge gate. It stops unless every check left evidence for the tarball it is about to submit.

These automated checks do not replace the build audit or the real-browser evidence, which stay mandatory for every release.

### The release record

The `stage` job uploads the `release-record` artifact and adds the same fields to the run summary:

| Field                           | Content                                                                                                                                                                                                                                                                          |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `repository`, `workflow`        | `inkryptapp/ml-dsa` and `inkryptapp/ml-dsa/.github/workflows/release.yml@refs/heads/main`.                                                                                                                                                                                       |
| `run`                           | Run ID, attempt and URL.                                                                                                                                                                                                                                                         |
| `commit`                        | The reviewed release commit.                                                                                                                                                                                                                                                     |
| `package`, `version`, `distTag` | `ml-dsa`, the version and `latest`.                                                                                                                                                                                                                                              |
| `tarball`                       | File name, SHA-256 and the SHA-512 integrity string npm reports.                                                                                                                                                                                                                 |
| `tooling`                       | Node.js and npm versions of the staging job.                                                                                                                                                                                                                                     |
| `checks`                        | Each check with its Node.js version. For `wasm` and the test jobs, also the SHA-256 of the tested tarball. For the test jobs, also the browser engine versions, the number of passed tests, the name of each skipped test, and the passed vectors by boundary and parameter set. |
| `buildAudit`, `browserEvidence` | The URLs from the dispatch and the real-browser matrix. For `reuse`, the URL is the source of the reused evidence.                                                                                                                                                               |
| `stage`                         | The outcome: `staged` with the stage ID and the provenance transparency log entry, or `submitting`, `uncertain` or `inconsistent`.                                                                                                                                               |

The record is written before the submission with the outcome `submitting`, and again after it. A record that still says `submitting` means the job ended during the submission: treat it as uncertain.

## Verify the stage

Approve only after every check in this section passes. Missing or inconsistent evidence blocks approval.

1. Download the record of the run and match the stage with your own npm session:

   ```sh
   gh run download <run-id> --repo inkryptapp/ml-dsa --name release-record --dir release-<run-id>
   node scripts/release/verify-stage.ts release-<run-id>/release-record.json <run-id> <stage-id>
   ```

   The script stops unless the record comes from that run, names that stage ID with the outcome `staged` and holds passing evidence from every check, by the same rules as the merge gate. For each check that does not meet them, it prints the reason, such as another tarball, a missing browser engine or vector, an undocumented skip or a wrong Node.js version. It then runs `npm stage view <stage-id>` and `npm stage download <stage-id>` against `https://registry.npmjs.org/`, whatever registry your npm configuration sets. It requires the `latest` tag and requires the SHA-256 and SHA-512 of the downloaded file to match the record. On success, it lists steps 2 to 5 below, which it cannot do itself, before it shows the approval command. It never approves.

2. Open the run page and confirm that every job passed and that the run SHA is the reviewed release commit. Compare the package, version, commit and workflow that the script prints with the run.
3. Confirm that GitHub private vulnerability reporting is turned on and verified, and that the reporting route in [`SECURITY.md`](../SECURITY.md) is correct. Follow [For maintainers: turn on private reporting](../SECURITY.md#for-maintainers-turn-on-private-reporting) and record its date and result with the release evidence. This applies to every approval, including the first release.
4. Open the build audit and real-browser evidence URLs from the record. Confirm that they cover this commit or, for `reuse`, that the reuse rule applies. For `full` and `current-stable`, this must print `true`: every browser run in the directory tested the tarball of the release run. If it prints `false` or an error, the evidence does not cover this stage. Reject the stage unless you only gave a wrong path.

   ```sh
   jq -s '.[-1].tarball.sha256 as $sha256 | length > 1 and all(.[:-1][]; .package.sha256 == $sha256)' \
     <evidence directory>/*.json release-<run-id>/release-record.json
   ```

   If Safari on iOS [ran on an earlier tarball](#real-browser-evidence), its record is in another directory. The SHA-256 of `dist/index.js` in that record must equal the one in the tarball whose SHA-256 you just compared.

5. Open the provenance transparency log entry that the script prints. Confirm that its signing certificate names repository `inkryptapp/ml-dsa`, workflow `.github/workflows/release.yml` on `refs/heads/main`, the reviewed commit and the run ID. The entry holds only a hash of the signed provenance statement, so it does not show the package or its digest. The [announcing workflow](#verify-the-publication-and-announce-it) checks both after the approval, in the attestation that npm publishes.
6. Approve that stage ID, and only that one, with npm 2FA:

   ```sh
   npm stage approve <stage-id> --registry=https://registry.npmjs.org/
   ```

7. [Verify the publication and announce it](#verify-the-publication-and-announce-it).

If any check fails, reject the stage by its ID with npm 2FA and do not approve it:

```sh
npm stage reject <stage-id> --registry=https://registry.npmjs.org/
```

Review each new stage ID independently. A stage's dist-tag cannot change, so a wrong tag needs a rejection and a new stage.

## Verify the publication and announce it

After you approve the stage, dispatch the announcing workflow with the ID of the release run:

```sh
gh workflow run announce.yml --repo inkryptapp/ml-dsa --ref main -f run-id=<run-id>
```

The workflow does nothing on a branch other than `main`. `main` can have moved since the release. The workflow tags the commit in the release record, not the head of `main`.

| Job        | What it does                                                                                                                                                                                                                                                                                                                                          |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `verify`   | Downloads the `release-record` artifact of the run. Requires the outcome `staged` and matches the public version to the record before it installs any dependency. Then generates the release notes. Passes the verified version and commit to `announce` as job outputs, and the notes as an artifact. Has only `contents: read` and `actions: read`. |
| `announce` | Runs only if `verify` passed. Creates the tag `v<version>` at the verified commit, reads it back from GitHub, and creates the GitHub Release with the notes. Has only `contents: write`.                                                                                                                                                              |

`verify` requires all of the following:

- `ml-dsa@<version>` is public, and `latest` names the same version.
- The SHA-256 and SHA-512 of the downloaded public tarball match the record.
- `gh attestation verify` accepts the signature of the provenance attestation that npm serves for the tarball.
- The attestation names `pkg:npm/ml-dsa@<version>` with that SHA-512, the repository `inkryptapp/ml-dsa`, `release.yml` on `refs/heads/main`, the recorded commit and the release run.

The job does not judge the recorded check results again. The `stage` job and [Verify the stage](#verify-the-stage) did so before the approval, and a later change to the check rules must not reject a public release.

If one of these fails, the workflow creates no tag and no release. The first word of the error says what to do:

| Error          | Meaning                                                                                                                          | Next step                                                                                                                                    |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `Pending`      | npm does not show the version, the tarball or the provenance yet, or the registry did not answer.                                | Confirm that the stage was approved. Wait, then dispatch the workflow again. If the provenance stays missing, investigate as for `Mismatch`. |
| `Mismatch`     | The public version, `latest`, the bytes or the provenance differ from the record.                                                | Do not tag, announce or publish again. Find the cause first.                                                                                 |
| `Unverifiable` | `gh` could not verify the provenance. It reports a network failure and a wrong signature, repository or tarball in the same way. | Read the error of `gh`. Dispatch the workflow again if the cause was temporary. Otherwise investigate as for `Mismatch`.                     |

### The release notes

[git-cliff](https://git-cliff.org) generates the notes with [`cliff.toml`](../cliff.toml). They cover the commits after the previous release tag through the recorded commit. The previous release tag is the highest `v<x.y.z>` tag in the history of that commit. The first release covers the whole history through its commit.

Breaking changes come first. Under each one, the notes show the first paragraph of every `BREAKING CHANGE:` footer. All commits follow, grouped by Conventional Commit type. The notes stay in the GitHub Release, and the repository keeps no changelog file.

### Retry the announcement

If only the `announce` job failed, open the run and select **Re-run failed jobs**. The job uses the release that `verify` already matched, even if `main` moved or a later version took `latest`. It does not contact npm. It reuses a tag that resolves to the recorded commit, and it changes nothing if the release is already published.

The job stops in these cases, which need a maintainer:

- **The tag resolves to another commit.** Do not announce the version. Find out who created the tag and why before you change it.
- **A draft release of the tag exists.** Delete the draft, then re-run the failed job.
- **GitHub refuses the new tag.** GitHub can refuse it if the workflow files at the recorded commit differ from those on `main`, because the job's token cannot change workflows. Create the tag with your own credentials, then re-run the failed job:

  ```sh
  git fetch origin main
  git push origin <recorded commit SHA>:refs/tags/v<version>
  ```

## Stop rules

When something in this table happens, approve and submit nothing until you know the cause. Changing the package name, using an npm token and relaxing the approval are never fallbacks: each needs a new maintainer decision.

| Problem                                                                                                           | What to do                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| You are not signed in to npm, or the account lacks 2FA, ownership or permission.                                  | Stop. Sign in, fix the account or ask an owner.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| The trust relationship expired or has a wrong value.                                                              | It [cannot be edited](https://docs.npmjs.com/trusted-publishers#trusted-publisher-configuration-expiry). Take its ID from `npm trust list ml-dsa --registry=https://registry.npmjs.org/`, run `npm trust revoke ml-dsa --id=<trust ID> --registry=https://registry.npmjs.org/` and create it again as in [Requirements](#requirements). If a run already failed, follow [Retry](#retry).                                                                                                                                         |
| A stage is pending that you cannot match to its source, or its version, tag or SHA-256 is not that of its source. | Approve nothing. Find out who submitted it, then reject it by its ID.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `npm stage approve` fails or its result is unclear.                                                               | Do not repeat it yet. Run both **Registry state** commands in [Prepare the evidence](#prepare-the-evidence). If the version is public, continue with [Verify the publication and announce it](#verify-the-publication-and-announce-it). Approve again only if the same stage is still pending and the version is not public. If the stage is gone and the version is not public, submit nothing: npm may still be processing the approval. Repeat both commands later, and ask every maintainer whether they rejected the stage. |
| The announcing workflow stops.                                                                                    | Follow [the first word of its error](#verify-the-publication-and-announce-it). Push the tag yourself only in the case that [Retry the announcement](#retry-the-announcement) describes, after the `verify` job passed.                                                                                                                                                                                                                                                                                                           |

The release workflow stops before submission, and submits nothing, when:

- the run is not a dispatch of `inkryptapp/ml-dsa/.github/workflows/release.yml` on `main`, or the run SHA is not `release-sha`;
- the run is a re-run (attempt 2 or later), or `registry-checked` is not `true`;
- the version is not `x.y.z` or does not match `package.json` and the packed file name;
- the build audit or real-browser evidence URL, or the matrix, is missing;
- the tarball's SHA-256 differs from the one recorded when it was built, so its bytes were changed or substituted;
- a check left no evidence, or `wasm` or a test job checked a tarball with another SHA-256;
- a test job did not record all three browser engines and all 1,938 vectors, or skipped a test that is not a documented exception;
- `test-node-22` did not run on Node.js 22, or `test-node-lts` ran on a version older than Node.js 26;
- an npm credential is in the environment, because OIDC must not fall back to a token;
- Node.js is older than 22.14.0, npm is older than 11.15.0, or the npm CLI does not support the running Node.js.

After `npm stage publish` runs, the job ends in one of these outcomes:

| Outcome        | Meaning                                                                                              | Next step                                                             |
| -------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `staged`       | npm staged the tested bytes, package and version, with a provenance log entry.                       | [Verify the stage](#verify-the-stage).                                |
| `inconsistent` | npm returned a stage ID, but the staged bytes, package or version differ, or there is no provenance. | Reject that stage ID with npm 2FA. Find the cause before a fresh run. |
| `uncertain`    | npm failed or reported no stage ID. The registry may still have accepted the submission.             | Do not re-run or approve. Follow [Retry](#retry).                     |

## Retry

This section covers a submission to npm. For a failure after the approval, see [Retry the announcement](#retry-the-announcement).

The release workflow never retries a submission and has no fallback.

1. Repeat the **Registry state** commands in [Prepare the evidence](#prepare-the-evidence) and open the npm website's **Staged Packages** tab to see pending stages and the public registry state.
2. If a stage of the version exists, reject it by its ID with npm 2FA. Never approve a stage from a run whose outcome is not `staged`.
3. If the version is already public, never publish it again. If its run recorded the outcome `staged`, continue with [Verify the publication and announce it](#verify-the-publication-and-announce-it). Otherwise investigate, because the announcing workflow refuses any other outcome.
4. Resolve the cause. Then dispatch a fresh run. A re-run of the same run cannot submit. Every replacement tarball needs a fresh run with all release checks and evidence.
5. If the fix must land on `main`, merge only that fix, through a reviewed pull request. The new head of `main` becomes the release commit. Wait for its CI run and compare the SHA-256 of [its tarball](#real-browser-evidence) with the one that the browsers tested. If it differs, repeat the browser runs. Check that the build audit still applies, then dispatch with the new SHA.
