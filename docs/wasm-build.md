# WebAssembly build

The package embeds one import-free wasm32 module that runs unmodified
[mldsa-native](https://github.com/pq-code-package/mldsa-native) for
ML-DSA-44, ML-DSA-65 and ML-DSA-87. The module is committed only as base64 in
`src/generated/mldsa-wasm.ts`. Ordinary TypeScript work uses that file and
needs neither Docker nor the submodule.

This record covers the build and its reproduction. The production stack
bound and the remaining build review belong to the stack audit
([#35](https://github.com/inkryptapp/ml-dsa/issues/35)), which updates this
file.

## Current build

| Item               | Value                                                                                                                                                                                                            |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Module SHA-256     | `ec782fa2475020a3c35eae4669ab58f40416f3864b5468f12072883f33203238`                                                                                                                                               |
| Module size        | 79,912 bytes                                                                                                                                                                                                     |
| Upstream           | mldsa-native v2.1.0, commit [`c9999d77599a9f0f0281ad745ad59a83f177b22c`](https://github.com/pq-code-package/mldsa-native/tree/c9999d77599a9f0f0281ad745ad59a83f177b22c), submodule `vendor/mldsa-native`         |
| Image              | `ghcr.io/webassembly/wasi-sdk@sha256:2165dc2bd1b000d7dedd8b908ae929fb14227455ef637c070037bdf51c81804f` (linux/amd64 manifest of [WASI SDK 35](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-35)) |
| Clang              | `clang version 23.1.6-wasi-sdk (https://github.com/llvm/llvm-project 5b10d2d74929eae78912771222c9855af97496f4)`                                                                                                  |
| wasm-ld            | `LLD 23.1.6 (https://github.com/llvm/llvm-project 5b10d2d74929eae78912771222c9855af97496f4)`                                                                                                                     |
| SDK `VERSION` file | `35.0+m`, `wasi-libc: 1b72a152edb3`, `llvm: 5b10d2d74929`, `llvm-version: 23.1.6`, `config: cd0673eeb91c`                                                                                                        |

## Prerequisites

- Git, with the submodule initialized at the pinned commit and no local
  changes:

  ```sh
  git submodule update --init vendor/mldsa-native
  ```

- Node.js 22.18 or later. The scripts are TypeScript run directly by Node.
- Docker or Podman able to run `linux/amd64` images. The scripts call
  `docker`, or `podman` when `docker` is not on `PATH`. Set `DOCKER` to choose
  another command. On arm64 hosts the image runs under emulation.

## Commands

| Command               | Effect                                                                                                            |
| --------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `npm run verify:wasm` | Rebuilds the module and fails unless it is byte-identical to the committed reference. Never writes the reference. |
| `npm run build:wasm`  | Rebuilds the module and rewrites `src/generated/mldsa-wasm.ts`.                                                   |
| `npm test`            | Checks the committed module (imports, exports, memory layout) without Docker.                                     |

Both rebuild commands run `scripts/wasm/main.ts`, which:

1. Requires `vendor/mldsa-native` to be checked out at the pinned commit and
   `.gitmodules`, `vendor/mldsa-native`, `scripts/wasm` and
   `src/workspace.ts` (the workspace slot table) to have no staged,
   unstaged or untracked changes.
2. Pulls the image by digest for `linux/amd64` unless a local `linux/amd64`
   copy of that digest exists, then checks that the local image is
   `linux/amd64`.
3. Streams `git archive` of the pinned commit's `mldsa/` directory into a new
   container with no network or implicit pull and runs `scripts/wasm/build.sh` in a fresh
   temporary directory. The container prints `clang --version`,
   `wasm-ld --version` and the SDK `VERSION` file to stderr, then writes the
   linked module to stdout. `main.ts` prints that stderr and rejects the build
   unless it reports Clang 23.1.6, LLD 23.1.6 and SDK LLVM 23.1.6.
4. Saves the rebuilt module to a new temporary directory, prints its path,
   and runs the module checks below.
5. For `verify`, `verifyReference` in `scripts/wasm/module.ts` reads the
   committed file, decodes its base64 string, compares the bytes with the
   rebuild, then requires the file text to equal what `build` would write. A
   difference fails with the first differing byte offset and both SHA-256
   digests. It never writes the file; `test/wasm-verify.test.ts` checks this
   without Docker.

The packed-package check must compare the bytes embedded in the packed ESM
with this reference.

## Compiler and linker settings

`scripts/wasm/build.sh` compiles the upstream amalgamated translation unit
[`mldsa/mldsa_native.c`](https://github.com/pq-code-package/mldsa-native/blob/c9999d77599a9f0f0281ad745ad59a83f177b22c/mldsa/mldsa_native.c)
three times from the upstream root, in the order 44, 65, 87. It uses the
portable C arithmetic and FIPS 202 code because no native backend is enabled.

Flags for every object:

```text
--target=wasm32-unknown-unknown -std=c99 -ffreestanding -O3
-mcpu=mvp -mbulk-memory-opt -fno-lto -Imldsa
-DMLD_CONFIG_MULTILEVEL_BUILD
-DMLD_CONFIG_NAMESPACE_PREFIX=mldsa
-DMLD_CONFIG_CORE_API_ONLY
-DMLD_CONFIG_NO_RANDOMIZED_API
-DMLD_CONFIG_CUSTOM_MEMCPY -Dmld_memcpy=__builtin_memcpy
-DMLD_CONFIG_CUSTOM_MEMSET -Dmld_memset=__builtin_memset
-DMLD_CONFIG_NO_ASM_VALUE_BARRIER
```

Per object:

| Object      | Defines                                                             |
| ----------- | ------------------------------------------------------------------- |
| `mldsa44.o` | `-DMLD_CONFIG_PARAMETER_SET=44 -DMLD_CONFIG_MULTILEVEL_WITH_SHARED` |
| `mldsa65.o` | `-DMLD_CONFIG_PARAMETER_SET=65 -DMLD_CONFIG_MULTILEVEL_NO_SHARED`   |
| `mldsa87.o` | `-DMLD_CONFIG_PARAMETER_SET=87 -DMLD_CONFIG_MULTILEVEL_NO_SHARED`   |

Link:

```text
wasm-ld --fatal-warnings --no-entry --export-memory --stack-first
  -z stack-size=262144 --initial-memory=1376256 --max-memory=1376256
  --export=mldsa{44,65,87}_{keypair,signature,verify}_internal
  --export=__stack_low --export=__stack_high --export=__heap_base
  mldsa44.o mldsa65.o mldsa87.o -o mldsa.wasm
```

`STACK_SIZE` and `MEMORY_PAGES` come from `scripts/wasm/module.ts`.
wasm-ld runs directly, so no WASI runtime, libc, start files or
post-link optimizer are involved. wasm-ld rejects unresolved symbols by
default, and the module checks require zero imports.

Observations from the initial build:

- `llvm-nm` shows `mldsa_ct_opt_blocker_u64`, the volatile zero word for the
  portable value barrier, defined only in `mldsa44.o`. `mldsa65.o` and
  `mldsa87.o` reference it. The only other undefined symbol outside the
  `mldsa_` namespace is the linker-provided `__stack_pointer`.
- `MLD_CONFIG_NO_ASM` is unset, so `mld_zeroize` keeps its empty
  `__asm__ __volatile__` compiler barrier
  ([`ct.h`](https://github.com/pq-code-package/mldsa-native/blob/c9999d77599a9f0f0281ad745ad59a83f177b22c/mldsa/src/ct.h#L345-L371)).
- `mld_memcpy` and `mld_memset` lower to `memory.copy` and `memory.fill`. The
  `target_features` section lists only `bulk-memory-opt`.
- The image's `clang.cfg` adds `--sysroot=/opt/wasi-sdk/share/wasi-sysroot`.
  Clang's freestanding `<stdint.h>` therefore includes the wasi-libc
  `<stdint.h>` for type definitions. No libc code is linked.

## Module checks

`checkModule` in `scripts/wasm/module.ts` is the single definition of these
checks. Every rebuild runs it, and `test/wasm-module.test.ts` runs it on the
committed module and on small synthetic modules that break each rule:

- The module validates and instantiates with no imports.
- It has exactly 13 exports: the nine functions
  `mldsa{44,65,87}_{keypair,signature,verify}_internal`, `memory`, and the
  globals `__stack_low`, `__stack_high` and `__heap_base`.
- The memory is an unshared `ArrayBuffer` of exactly `MEMORY_PAGES` pages,
  and `memory.grow(1)` fails, so the initial and maximum sizes are equal.
- The stack comes first: `__stack_low` is 0, the stack is exactly
  `STACK_SIZE` bytes, and `__stack_high` is 16-byte aligned and below
  `__heap_base`.
- Every data segment is active with a constant offset and lies within
  `__stack_high` to `__heap_base`.
- The workspace starts at the first 16-byte boundary at or above
  `__heap_base`. Its end, after the message slot at full capacity, must fit
  in memory, and `MEMORY_PAGES` must be the smallest page count that holds
  it.

The workspace slots (`WORKSPACE_SLOTS`, from spec #21 Implementation
Decision 5) are constants, so `test/wasm-module.test.ts` checks them
directly: the first slot is at offset 0, every offset is 16-byte aligned,
every capacity is a positive integer, the ranges are disjoint in address
order, and the message slot ends 1,061,039 bytes after the workspace start,
including padding.

## Memory layout

| Region                                  |     Start |           Exclusive end |     Bytes |
| --------------------------------------- | --------: | ----------------------: | --------: |
| Stack (`__stack_low` to `__stack_high`) |         0 |                 262,144 |   262,144 |
| Static data                             |   262,144 | 263,376 (`__heap_base`) |     1,232 |
| Workspace                               |   263,376 |               1,324,415 | 1,061,039 |
| Unused                                  | 1,324,415 |               1,376,256 |    51,841 |

`__heap_base` is already 16-byte aligned, so the workspace has no leading
padding. Total memory is 21 pages (1,376,256 bytes), derived from the
workspace end of the actual link.

## Candidate stack sizing

The stack is 256 KiB pending the stack audit in
[#35](https://github.com/inkryptapp/ml-dsa/issues/35). That size is acceptable
only if the justified peak is at most 128 KiB.

Runtime high-water marks on this build, in bytes. The stack was filled with
a pattern before each call and the lowest changed byte was recorded. The run
used 300 random seeds per set, messages of 0 to 2,977 bytes, empty and
255-byte contexts, and verification of both valid and single-bit-modified
signatures.

| Set | `keypair_internal` | `signature_internal` | `verify_internal` (accept and reject) |
| --- | -----------------: | -------------------: | ------------------------------------: |
| 44  |             27,232 |               48,608 |                                28,960 |
| 65  |             42,592 |               72,160 |                                44,608 |
| 87  |             71,008 |              111,104 |                                73,280 |

These values equal the static `llvm-objdump` estimates for the earlier core
probe ([#10](https://github.com/inkryptapp/ml-dsa/issues/10#issuecomment-7685308550)).
The largest is 111,104 bytes in `mldsa87_signature_internal`. The 256 KiB
stack is 2.36 times that value. Measured writes do not bound
unexercised paths or untouched frame space. The audit in #35 must establish
the worst-case peak from the linked code before this size is accepted.

## Reproducing on arm64 macOS

Under Podman without Rosetta, a full build took about 25 seconds. Run the
command in a foreground terminal. In a background shell job, the attached
container received a stop signal before compiling and never finished.
