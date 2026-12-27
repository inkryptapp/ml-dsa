# Security policy

This policy covers the `ml-dsa` package: its TypeScript code, its build of [mldsa-native](https://github.com/pq-code-package/mldsa-native) and its release process.

## Report a vulnerability

**Private reporting is not turned on yet.** Until it is, the link below does not open a form. Open a [public issue](https://github.com/inkryptapp/ml-dsa/issues/new) that asks the maintainers for a private contact, and leave out every detail of the problem.

Report the problem in private through GitHub:

1. Open [a new private report](https://github.com/inkryptapp/ml-dsa/security/advisories/new). You need a GitHub account.
2. Say which version or commit you used, and on which browser or Node.js version.
3. Describe how to reproduce the problem and what an attacker gains. Use test keys, never a real seed.

The report is private. You, the maintainers and anyone they invite to help can read it. Do not describe the problem in a public issue, pull request or discussion.

If the problem is in the C code of mldsa-native, also report it through [the private route of that project](https://github.com/pq-code-package/mldsa-native/security).

No version is on npm yet. Report problems against the `main` branch.

## Threat model

| Party or data                                        | Assumption                                                                                                                                                                     |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Messages, contexts, public keys and signatures       | Untrusted bytes. The package checks their type, storage and length. mldsa-native does the cryptographic checks.                                                                |
| JavaScript in the same page, worker or thread        | Trusted. It can read your buffers and replace functions that the package calls, so the package cannot protect a seed from a malicious dependency or from cross-site scripting. |
| The caller                                           | Trusted to generate the seed and the signing randomness from a cryptographically secure source, to keep both secret, and to use new randomness for every signature.            |
| The JavaScript engine, operating system and hardware | Trusted to run the code as written and to keep other processes out of its memory.                                                                                              |

These attacks are out of scope:

- Power, electromagnetic, speculative execution and fault injection attacks. mldsa-native [excludes them too](https://github.com/pq-code-package/mldsa-native/blob/c9999d77599a9f0f0281ad745ad59a83f177b22c/README.md#security).
- Exhausting CPU time with many requests. Each call blocks its thread, and the only limit the package sets is the input size.

The package is not a FIPS 140 validated module.

## What the package checks

- It accepts only `Uint8Array` views over attached, fixed-length, non-shared memory. Another thread therefore cannot change an input during a call.
- It checks every type and length before it copies an input into WebAssembly memory. It checks the memory layout of each new WebAssembly instance before the first copy.
- It rejects signing randomness that is all zeros. The check reads all 32 bytes every time, so its result reveals only whether they are all zero. It cannot show that the bytes are random, new or independent of the seed.
- It treats only one result code of the C verification function, `MLD_ERR_INVALID_SIGNATURE`, as an invalid signature. Every other error code throws, so a failure never looks like an answer.

The README lists [the order of all checks](README.md#results-and-errors).

## Upstream countermeasures and timing

The package compiles the mldsa-native sources without changes. It keeps their clearing of intermediate buffers and their barriers against compiler optimizations that could add secret-dependent timing. For the value barrier, which hides secret values from the optimizer, the build selects the portable version of mldsa-native. That version reads a `volatile` variable, while the default version uses inline assembly.

**The package makes no constant-time claim for JavaScript, WebAssembly or browser JIT compilers.** mldsa-native tests its native code for secret-dependent timing. Those tests do not cover this WebAssembly module, because each JavaScript engine compiles it again. No upstream constant-time test uses the portable value barrier either. The build record explains [what the upstream tests cover and what they do not](docs/wasm-build.md#constant-time-evidence-and-its-limits).

## Memory that each operation clears

Every operation copies its inputs into WebAssembly memory that only the package uses. The package keeps no seed and no expanded secret key between calls, so each signature expands the seed again.

After each operation that entered this memory, the package overwrites two ranges with zeros:

| Range              | Start         | End, exclusive                                                                    | Contents                                                                                                                                                                    |
| ------------------ | ------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C stack            | `__stack_low` | `__stack_high`                                                                    | The whole linear stack, whatever part of it the call used                                                                                                                   |
| Inputs and outputs | `__heap_base` | Start of the message slot plus the length of this call's message (0 for `keygen`) | The full slots for the seed, signing randomness, public key, expanded secret key, signature and context prefix, the padding between them, and the message bytes of the call |

This happens after a success, an invalid signature, an error code from C and an exception. It happens before the call returns or throws. The package does not clear the static data between the two ranges, which holds constants and no caller data, or the part of the message slot that the call did not use. The build record has [the current addresses](docs/wasm-build.md#memory-layout).

### What this does not clear

The package clears memory only while JavaScript can still run and the overwrite succeeds. It cannot clear:

- your own copies of the seed, the randomness and the messages
- WebAssembly local variables and CPU registers
- the native stack of the JavaScript engine, and any copies that the engine or the operating system makes, for example in swap space or a crash dump
- anything after an abrupt end, such as a killed process, a closed tab or a terminated worker

You can overwrite your own buffer with `seed.fill(0)` when you no longer need it. JavaScript does not guarantee that no other copy exists.

## Recovery after a failure

| Event                                                               | What the call does                                                                                                                         | The next call                                   |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| C returns an error code, or the package's own code throws           | Clears the memory and throws                                                                                                               | Uses the same WebAssembly instance              |
| A C function throws, for example on a WebAssembly trap              | Clears the memory, discards the instance and throws the same exception                                                                     | Creates a new instance from the compiled module |
| Clearing the memory fails                                           | Discards the instance and throws an `AggregateError`, even if a result was ready. Its `errors` hold any earlier exception and this failure | Creates a new instance from the compiled module |
| The first start of WebAssembly fails                                | Throws the same exception                                                                                                                  | Starts again from the embedded bytes            |
| A new instance cannot be created after an earlier one was discarded | Throws the same exception                                                                                                                  | Tries again from the compiled module            |

The package never repeats a failed operation within the same call. Discarding an instance does not prove that its memory was erased. Private Node.js tests exercise each of these paths on the WebAssembly bytes the package ships: the operation paths for all three parameter sets, and the initialization paths, which the sets share, once.

## For maintainers: turn on private reporting

Do this before anything is published on npm, including a release candidate. You need the admin role for the repository.

1. Open **Settings** in the repository.
2. Under **Security and quality** in the sidebar, select **Advanced Security**.
3. Next to **Private vulnerability reporting**, select **Enable**.
4. Run this command and confirm that it prints `true`:

   ```sh
   gh api repos/inkryptapp/ml-dsa/private-vulnerability-reporting --jq .enabled
   ```

5. Sign in with a GitHub account that has no access to the repository. Open [the report form](https://github.com/inkryptapp/ml-dsa/security/advisories/new) and submit a report titled "Test report, please ignore".
6. With a maintainer account, confirm that you got a notification and can open the report. Every maintainer who handles reports must do this check.
7. While signed out, confirm that the report is not visible.
8. Close the test report.
9. Delete the paragraph in this file that says private reporting is not turned on yet.
10. Record the date and the result of these checks with the release evidence.

GitHub documents [the setting](https://docs.github.com/en/code-security/security-advisories/working-with-repository-security-advisories/configuring-private-vulnerability-reporting-for-a-repository) and [the reporter's view](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability).
