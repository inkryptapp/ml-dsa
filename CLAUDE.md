# ml-dsa

A synchronous, ESM-only TypeScript package exposing ML-DSA-44,
ML-DSA-65, and ML-DSA-87 through WebAssembly, built from unmodified
mldsa-native C sources with zero runtime dependencies.

## Design principles

- Keep the port small enough to follow from a TypeScript call to the upstream C function and back.
- Preserve mldsa-native's threat model and safeguards. Leave cryptographic validation and algorithm-specific countermeasures to upstream.
- Trust JavaScript running in the same page or worker. Treat messages, public keys, and signatures as untrusted bytes.
- Add safeguards only for concrete risks introduced by the port or upstream preconditions. Prefer a simple boundary check and a focused regression test.
- Prefer direct code and existing tools. Introduce abstractions only when a specific requirement or demonstrated failure justifies them.
- Treat conformance to NIST ACVP and Wycheproof test vectors as a non-negotiable correctness requirement across all three parameter sets. Never weaken, skip, or modify applicable vectors to accommodate the implementation.

## Development

- Keep each PR focused on one independently reviewable change and its tests.
- Separate large vector fixtures and vendored sources from handwritten logic.
- Run oxlint and oxfmt on staged files in a pre-commit hook. Apply only safe fixes and require braces around conditional bodies.
- Use Conventional Commits.

## Agent skills

### Issue tracker

Issues live in GitHub Issues for `inkryptapp/ml-dsa` (via the `gh` CLI). See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.
