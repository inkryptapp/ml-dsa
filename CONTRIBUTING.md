# Contributing

## Set up

Use Node.js 22 or later and the npm version bundled with it.

```sh
npm ci
```

`npm ci` installs the exact development tools pinned in `package-lock.json` and installs the pre-commit hook through the `prepare` script. The package has no runtime dependencies. Add tools to `devDependencies` only, with an exact version.

Each Git worktree needs its own `npm ci`. The hook is shared by all worktrees of a clone and stops a commit when it cannot find the local tools.

## Run the checks

| Command                  | What it checks                                                                     |
| ------------------------ | ---------------------------------------------------------------------------------- |
| `npm run check`          | Runs `lint`, `format:check` and `typecheck`. CI runs this command.                 |
| `npm run lint`           | oxlint, with warnings treated as errors.                                           |
| `npm run format:check`   | oxfmt, without writing files.                                                      |
| `npm run typecheck`      | Strict TypeScript, without emitting files.                                         |
| `npm run format`         | Formats the whole tree in place.                                                   |
| `npm run check:pr-title` | Checks a pull request title read from standard input against Conventional Commits. |
| `npm test`               | Runs the Vitest suite.                                                             |

The checks never modify files. CI fails if they leave the worktree changed.

The checks enforce these rules:

- TypeScript compiles in strict mode with target ES2022 and the `ES2022`, `ES2024.ArrayBuffer` and `WebWorker` libraries. Implicit `any` fails the type check.
- Every conditional body needs braces.
- Explicit `any`, non-null assertions and `@ts-` suppression comments are errors.
- Type assertions are errors. A WASM boundary may use one when nothing else can express the type. Put a disable comment directly above it that states why:

  ```ts
  // oxlint-disable-next-line typescript/consistent-type-assertions -- <why this is safe>
  ```

  Unused disable comments are errors, so a justification cannot outlive its assertion.

`vendor/`, `src/generated/` and `test/vectors/` are excluded from linting, formatting and type checking roots. Never reformat or edit pinned vector files or vendored sources by hand.

## Commit

The pre-commit hook runs lint-staged on staged files only. It applies oxlint's safe fixes, formats with oxfmt and re-stages the result. Unstaged changes in the same files are hidden during the run and restored afterwards. If a problem has no safe fix, the commit stops so you can fix it by hand.

Write commit messages in [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) format.

## Open a pull request

- Keep each pull request focused on one independently reviewable change and its tests.
- Put generated files, vendored sources and large test fixtures in separate commits or pull requests from handwritten logic.
- Give the pull request a Conventional Commits title, such as `feat: verify ML-DSA-87 signatures`. A CI check validates it, and the maintainer squash-merges with that title as the commit message. To check a title locally:

  ```sh
  printf '%s\n' 'feat: verify ML-DSA-87 signatures' | npm run check:pr-title
  ```

All checks must pass before a pull request can merge.
