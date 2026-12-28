# Contributing

## Set up

Develop with Node.js 22.22.1 or later and [pnpm](https://pnpm.io/installation) 10 or later. The `packageManager` field in `package.json` pins the exact version, and pnpm downloads and runs that version when another one is installed. The pinned lint-staged in the pre-commit hook needs 22.22.1, Vitest needs 22.12, and the WebAssembly scripts run TypeScript directly, which needs 22.18. The `engines` field stays at `>=22` because it describes what consumers of the package need, not what development needs.

```sh
pnpm install
pnpm exec playwright install --only-shell chromium firefox webkit
```

`pnpm install` installs the exact development tools pinned in `pnpm-lock.yaml` and runs the `prepare` script, which points Git's `core.hooksPath` at the committed hooks in `.githooks/`. The package has no runtime dependencies. Add tools to `devDependencies` only, with an exact version.

`pnpm-workspace.yaml` lists the dependencies whose build scripts must not run. `pnpm install` fails when another dependency has a build script. Review the script, then add the package to `allowBuilds`. CI installs with `--ignore-scripts`, which skips this check.

The second command downloads the headless Chromium, Firefox and WebKit builds that the pinned Playwright version uses. `pnpm test` fails without them. Run the command again after a Playwright update. On Linux, add `--with-deps` to install the system libraries that the browsers need.

Each Git worktree needs its own `pnpm install`. The `core.hooksPath` setting is shared by all worktrees of a clone, and each worktree runs its own version of the hook. The hook stops a commit when the worktree has no local tools. Git runs no hook in a worktree whose branch has no `.githooks/`. `pnpm run` does not install missing dependencies.

pnpm is for development only. The package tests pack with `npm pack` and install the tarball with `npm install`, because the release uses npm and applications may. Use the npm version bundled with Node.js.

## Run the checks

| Command                   | What it checks                                                                     |
| ------------------------- | ---------------------------------------------------------------------------------- |
| `pnpm run check`          | Runs `lint`, `format:check` and `typecheck`. CI runs this command.                 |
| `pnpm run lint`           | oxlint, with warnings treated as errors.                                           |
| `pnpm run format:check`   | oxfmt, without writing files.                                                      |
| `pnpm run typecheck`      | Strict TypeScript, without emitting files.                                         |
| `pnpm run format`         | Formats the whole tree in place.                                                   |
| `pnpm run check:pr-title` | Checks a pull request title read from standard input against Conventional Commits. |
| `pnpm test`               | Runs the Vitest suite, including the checks of the committed WebAssembly module.   |

The checks never modify files. CI fails if they leave the worktree changed.

`pnpm test` also checks that the package and native WebCrypto accept each other's keys and signatures. It prints the runtime version and the result of each check, with the reason for a skip or failure. If your environment selects another Vitest reporter that hides this report, add `--reporter=default`. Node.js 26 and later and Playwright Chromium must support every operation, so a missing one fails. On older Node.js versions, a check is skipped if the runtime demonstrably lacks an operation it needs. Any other error or a wrong result fails everywhere.

## Rebuild the WebAssembly module

Ordinary TypeScript work uses the committed module in `src/generated/` and needs neither the submodule nor a container runtime. To rebuild or verify the module, initialize the pinned upstream sources and have Docker or Podman able to run `linux/amd64` images:

```sh
git submodule update --init vendor/mldsa-native
pnpm run verify:wasm   # rebuild and require byte-identical output; never writes the reference
pnpm run build:wasm    # rebuild and rewrite src/generated/mldsa-wasm.ts
```

[docs/wasm-build.md](docs/wasm-build.md) records the toolchain, flags, memory layout and the checks every rebuild passes.

## Continuous integration

Every pull request and push to `main` runs these workflows:

| Workflow                         | What it runs                                                                   |
| -------------------------------- | ------------------------------------------------------------------------------ |
| `.github/workflows/ci.yml`       | The shared checks, then the job `Required checks`, which judges their results. |
| `.github/workflows/pr-title.yml` | `pnpm run check:pr-title` on the pull request title (pull requests only).      |

A pull request that changes `scripts/browser/` also runs `.github/workflows/ios-safari.yml`, which tests it in Safari in the iOS Simulator. This is not a required check.

`.github/workflows/checks.yml` holds the shared checks. The [release workflow](docs/releasing.md) runs the same file, so a release passes exactly what a pull request passes. It packs the package once, and every check of the package uses that tarball.

| Job       | What it runs                                                                                                                                                                                                  |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pack`    | Builds and packs the tarball, and reports its SHA-256.                                                                                                                                                        |
| `quality` | `pnpm run check`, then confirms the worktree is unchanged.                                                                                                                                                    |
| `wasm`    | `node scripts/wasm/main.ts verify --tarball <tarball>` with the submodule checked out and no development dependencies installed. Rebuilds the module and compares it with the committed and the packed bytes. |
| `test`    | `pnpm test` with `ML_DSA_TARBALL` set to the tarball, on Node.js 22 and the current active LTS release, each with Playwright Chromium, Firefox and WebKit.                                                    |

### What the checks must prove

Each check job except `pack` leaves an evidence file. The rules for these files are in `scripts/release/checks.ts`. `Required checks` fails if a job failed, was skipped or left no evidence, or if the `wasm` or a `test` job used a tarball with another SHA-256.

A `test` job leaves evidence only if its Vitest JSON report shows all of the following:

- Each of the 1,938 applicable ACVP and Wycheproof records passed exactly once. The job names every record that is missing, repeated, unexpected, failed or skipped, with its pinned file, suite, set, group and `tcId`.
- The tests passed that publicly verify the 270 ACVP and 233 Wycheproof signatures, and the test that the installed package is the tarball.
- Every test file listed in `REQUIRED_FILES` ran and passed, and every file in `TEST_COUNTS` ran exactly that number of tests. These are the RFC 10073 examples and controls, the browser contexts and policies, and the native WebCrypto checks.
- The suite ran on the Node.js version that the evidence records: Node.js 22 for one job, Node.js 26 or later for the other.
- No test was skipped, apart from the macOS tests in `test/browser/browsers.test.ts` and, on Node.js 22 only, the native WebCrypto checks in `test/interop/node.test.ts`.

If you rename, move, add or remove a required test, update the lists in `scripts/release/checks.ts` in the same pull request, and their independent copy in `test/release/evidence.test.ts`. No check measures speed.

### Required GitHub checks

`.github/rulesets/main.json` is the ruleset for `main`. It requires the checks `Required checks` and `Conventional Commits title` from GitHub Actions, allows only squash merges of pull requests, and blocks force pushes and deletion. Nobody can bypass it.

Merging a change to this file does not change the repository settings. A repository administrator applies it:

```sh
# The first time
gh api --method POST repos/inkryptapp/ml-dsa/rulesets --input .github/rulesets/main.json
# After a change, with the ID that `gh api repos/inkryptapp/ml-dsa/rulesets` lists
gh api --method PUT repos/inkryptapp/ml-dsa/rulesets/<id> --input .github/rulesets/main.json
# Use the checked pull request title for the squash commit
gh api --method PATCH repos/inkryptapp/ml-dsa -f squash_merge_commit_title=PR_TITLE -f squash_merge_commit_message=PR_BODY
```

Confirm the rules that apply with `gh api repos/inkryptapp/ml-dsa/rules/branches/main`. Until the ruleset is applied, GitHub does not block a merge with failed or missing checks.

### Rules in the code

The checks enforce these rules:

- TypeScript extends [`@tsconfig/strictest`](https://github.com/tsconfig/bases) with target ES2022 and the `ES2022`, `ES2024.ArrayBuffer` and `WebWorker` libraries. Besides `strict`, this turns on checks such as `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noPropertyAccessFromIndexSignature` and unused locals and parameters. The config turns the preset's `skipLibCheck` back off so declaration files are checked too. Implicit `any` fails the type check.
- Every conditional body needs braces.
- Explicit `any`, non-null assertions and `@ts-` suppression comments are errors.
- Type assertions are errors. A WASM boundary may use one when nothing else can express the type. Put a disable comment directly above it that states why:

  ```ts
  // oxlint-disable-next-line typescript/consistent-type-assertions -- <why this is safe>
  ```

  Unused disable comments are errors, so a justification cannot outlive its assertion.

`vendor/`, `src/generated/` and `test/vectors/` are excluded from linting, formatting and type checking roots. Never reformat or edit pinned vector files or vendored sources by hand.

## Commit

The pre-commit hook, `.githooks/pre-commit`, runs lint-staged on staged files only. It applies oxlint's safe fixes, formats with oxfmt and re-stages the result. Unstaged changes in the same files are hidden during the run and restored afterwards. If a problem has no safe fix, the commit stops so you can fix it by hand.

Write commit messages in [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) format.

## Open a pull request

- Keep each pull request focused on one independently reviewable change and its tests.
- Put generated files, vendored sources and large test fixtures in separate commits or pull requests from handwritten logic.
- Give the pull request a Conventional Commits title, such as `feat: verify ML-DSA-87 signatures`. A CI check validates it, and the maintainer squash-merges with that title as the commit message. To check a title locally:

  ```sh
  printf '%s\n' 'feat: verify ML-DSA-87 signatures' | pnpm run check:pr-title
  ```

- Mark a breaking change with `!` in the title or with a `BREAKING CHANGE: <explanation>` footer in the description, which becomes the body of the squash commit. Keep the explanation in one paragraph. The [release notes](docs/releasing.md#the-release-notes) list breaking changes first and group all commits by type.

All checks must pass before a pull request can merge.
