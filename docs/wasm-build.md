# WebAssembly build

The package embeds one import-free wasm32 module that runs unmodified
[mldsa-native](https://github.com/pq-code-package/mldsa-native) for
ML-DSA-44, ML-DSA-65 and ML-DSA-87. The module is committed only as base64 in
`src/generated/mldsa-wasm.ts`. Ordinary TypeScript work uses that file and
needs neither Docker nor the submodule.

This record covers the build, its reproduction and the
[build audit](#build-audit) that sets the stack and memory sizes
([#35](https://github.com/inkryptapp/ml-dsa/issues/35)). Git history keeps
earlier versions of the record.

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
| Stack              | 262,144 bytes (`STACK_SIZE`), 2.36 times the audited peak of 111,104 bytes                                                                                                                                       |
| Memory             | 21 pages, 1,376,256 bytes (`MEMORY_PAGES`), fixed                                                                                                                                                                |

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

| Command                | Effect                                                                                                            |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `pnpm run verify:wasm` | Rebuilds the module and fails unless it is byte-identical to the committed reference. Never writes the reference. |
| `pnpm run build:wasm`  | Rebuilds the module and rewrites `src/generated/mldsa-wasm.ts`.                                                   |
| `pnpm test`            | Checks the committed module without Docker: imports, exports, memory layout, digest and measured stack use.       |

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
5. Disassembles the rebuilt module with the image's `llvm-objdump`, prints
   every stack frame and the worst-case stack use of each entry point, and
   fails unless these bounds equal the audit record and the stack is at
   least twice the peak. See [Static stack analysis](#static-stack-analysis).
6. For `verify`, `verifyReference` in `scripts/wasm/module.ts` reads the
   committed file, decodes its base64 string, compares the bytes with the
   rebuild, then requires the file text to equal what `build` would write. A
   difference fails with the first differing byte offset and both SHA-256
   digests. It never writes the file; `test/wasm-verify.test.ts` checks this
   without Docker.
7. For `verify`, requires the rebuilt module to have the
   [audited digest](#build-audit).
8. For `verify --tarball <path>`, requires `dist/index.js` in that package
   tarball to embed exactly one module, with the rebuilt bytes. A difference
   fails with the first differing byte offset and both SHA-256 digests.

CI and the release workflow run `verify --tarball` on the same tarball that
the Vitest jobs install and test.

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
- The stack pointer, the mutable global 0, starts at `__stack_high`, and
  the module has no start function that could move it before the first call.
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

## Build audit

This audit covers the module with SHA-256
`ec782fa2475020a3c35eae4669ab58f40416f3864b5468f12072883f33203238`, built from
the source pin, image, tools and flags recorded above. `AUDITED_SHA256` in
`scripts/wasm/stack.ts` holds the digest. `pnpm test` fails when the
committed module has another one, and `pnpm run verify:wasm` fails when the
rebuilt module does.

The audit sets the stack and memory sizes and reviews the build. It does not
establish production conformance. The full vector suite and the release gates
must run on this binary and identify it by this digest. A result for another
digest is not evidence for this build.

### Review results

- **Upstream changes.** The pin is the first one in this repository, so
  there is no earlier pin to compare with. It is the `v2.1.0` tag. The
  [release notes](https://github.com/pq-code-package/mldsa-native/blob/c9999d77599a9f0f0281ad745ad59a83f177b22c/RELEASE.md)
  list new native backends, which this build does not compile, and lower RAM
  use under `MLD_CONFIG_REDUCE_RAM`, which this build does not set. They
  state that total stack use exceeds the allocation totals in
  `mldsa_native.h`. The static analysis below confirms that.
- **Licenses.** Upstream offers the library under Apache-2.0 OR ISC OR MIT
  ([`LICENSE`](https://github.com/pq-code-package/mldsa-native/blob/c9999d77599a9f0f0281ad745ad59a83f177b22c/LICENSE)).
  All 36 C sources and headers that the portable build can include
  (`mldsa/*.{c,h}`, `mldsa/src/*.{c,h,inc}` and `mldsa/src/fips202/*.{c,h}`)
  carry that SPDX identifier. The module has no imports, and its 76 functions
  are all upstream `mldsa_` and `mld_` functions, so it contains no libc or
  compiler runtime code. [`THIRD_PARTY_NOTICES`](../THIRD_PARTY_NOTICES)
  holds the notices that ship with the package.
- **Compiler and linker settings.** The flags in
  [Compiler and linker settings](#compiler-and-linker-settings) equal spec
  #21, Implementation Decision 6. The module's `producers` section names only
  Clang 23.1.6, and `target_features` lists only `bulk-memory-opt`. The
  module has no table, no element section and no start function.
- **Stack placement.** `--stack-first` puts the stack at addresses 0 to
  262,144, below the static data and the workspace. A stack overflow would
  address memory below 0 and trap. It could not overwrite static data or the
  workspace, so the margin below is not the only protection.
- **Stack pointer.** The `GLOBAL` section holds four globals. Global 0 is
  the only mutable one, starts at 262,144 (`__stack_high`) and is not
  exported. Every exported call therefore starts with the stack pointer at
  `__stack_high`, unless an earlier call trapped. `checkModule` requires
  that initial value and rejects a start function.
- **Volatile value barrier.** `MLD_CONFIG_NO_ASM_VALUE_BARRIER` selects the
  [volatile global barrier](https://github.com/pq-code-package/mldsa-native/blob/c9999d77599a9f0f0281ad745ad59a83f177b22c/mldsa/src/ct.h#L36-L112).
  The linked module keeps it: 110 `i64.load` instructions read the 8-byte
  word at address 263,360, and no instruction stores to that address. The
  word is the only static memory outside the data segment (262,144 to
  263,360). It lies below `__heap_base` (263,376), so clearing the workspace
  leaves it at zero.
- **Zeroization.** `MLD_CONFIG_NO_ASM` is unset, so
  [`mld_zeroize`](https://github.com/pq-code-package/mldsa-native/blob/c9999d77599a9f0f0281ad745ad59a83f177b22c/mldsa/src/ct.h#L345-L371)
  keeps its compiler barrier. The module contains 132 `memory.fill`
  instructions. In the runtime measurement below, none of the 1,145 calls
  left a nonzero byte in a stack that was zero before the call. Upstream
  [does not guarantee this](https://github.com/pq-code-package/mldsa-native/blob/c9999d77599a9f0f0281ad745ad59a83f177b22c/API-CONVENTIONS.md#secret-data-left-on-the-stack),
  and the measurement cannot see WebAssembly locals or the engine's own
  stack. Spec [#21](https://github.com/inkryptapp/ml-dsa/issues/21)
  requires the package runtime to clear the whole stack after every
  operation.

### Constant-time evidence and its limits

Upstream runs its
[constant-time tests](https://github.com/pq-code-package/mldsa-native/blob/c9999d77599a9f0f0281ad745ad59a83f177b22c/.github/workflows/ct-tests.yml)
with a patched Valgrind that also reports variable-latency instructions. This
build uses Clang 23.1.6 with plain `-O3`. The workflow at the pin contains
that pairing: its compiler matrix includes
[`valgrind-varlat_clang23`](https://github.com/pq-code-package/mldsa-native/blob/c9999d77599a9f0f0281ad745ad59a83f177b22c/.github/workflows/ct-tests.yml#L28)
and every compiler runs the
[`-O3` step](https://github.com/pq-code-package/mldsa-native/blob/c9999d77599a9f0f0281ad745ad59a83f177b22c/.github/workflows/ct-tests.yml#L56-L60).
Both Clang 23 jobs passed on the pinned commit:
[x86_64](https://github.com/pq-code-package/mldsa-native/actions/runs/45774975368/job/139762212037)
and
[AArch64](https://github.com/pq-code-package/mldsa-native/actions/runs/45774975368/job/139762212267).

A toolchain or flag change whose Clang major and optimization level are not
both in upstream's workflow at the pin blocks the build until a new decision
is made.

Of the 1,278 upstream check runs on the pinned commit, 1,248 passed, 28 were
skipped and two failed. Neither failure uses Clang or this configuration:
`AWS-LC (HEAD) / Prefix test (Prefix+Debug, macos-15-intel)` failed while
Homebrew fetched a tap, and `Compiler tests (gcc-8, x86_64, -O3)` failed for
a reason this audit could not determine, because GitHub no longer served
its log.

These native results are not a timing guarantee for the WebAssembly module:

- They test x86_64 and AArch64 Linux machine code. The package runs wasm32
  code that each JavaScript engine compiles again, with its own code
  generation and tiering.
- Upstream builds the tests with `-DMLD_CONFIG_CT_TESTING_ENABLED` and
  `-DMLD_CONFIG_KEYGEN_PCT`. This build sets neither.
- Upstream's tests use the default empty inline assembly value barrier. No
  upstream job at the pin sets `MLD_CONFIG_NO_ASM_VALUE_BARRIER`, so the
  volatile global barrier this build uses has no constant-time test
  upstream. The review above confirms only that its loads remain in the
  linked code.
- Valgrind observes the inputs that the tests run, not every path.

The package makes no constant-time guarantee for JavaScript, WebAssembly or
browser JITs (spec #21, Implementation Decision 5).

### Static stack analysis

`analyzeStack` in `scripts/wasm/stack.ts` reads the output of
`llvm-objdump -d --no-show-raw-insn` from the pinned image for the linked,
optimized module. Each `build:wasm` and `verify:wasm` run repeats it on the
rebuilt bytes. `test/wasm-stack.test.ts` covers the analysis with small
disassembly listings, including each rejected shape.

The analysis accepts only the frame shapes below and direct calls. It fails
on anything else, so a new shape stops the build until someone reviews it.
It accounts for each concern as follows.

- **Entry points.** The analysis starts at the function index that the
  module's export section gives for each of the nine exports. The listing
  must name that function like the export.
- **Nested calls.** The analysis follows every direct call from each entry
  point and keeps the lowest frame base on any path. It assumes that each
  call happens with the caller's whole frame allocated. This build has 76
  functions, 565 `call` instructions and 28 functions with a frame.
- **Alignment.** A realigned frame starts at `(sp - size) & -align`. The
  analysis computes that address from the stack pointer on each path, so the
  padding is exact. 23 frames realign to 32 bytes for upstream's `MLD_ALIGN`
  buffers. The padding is 0 on every deepest path.
- **Temporaries and spills.** On wasm32, LLVM keeps scalar temporaries and
  spilled values in WebAssembly locals and on the operand stack. The engine
  holds those outside linear memory. A value that needs an address lives in
  the function's frame, so the prologue constant is the function's whole
  linear allocation. No function touches the stack pointer outside its
  prologue and its restores.
- **Accesses below the stack pointer.** A leaf may use up to 128 bytes below
  the stack pointer without moving it. The analysis counts such a frame like
  any other and rejects a call from it. This build has one:
  `mldsa_polyt0_pack` uses 32 bytes. It is not on a deepest path.
- **Variable-sized allocation.** A function may read the stack pointer once,
  as its first instruction. Each later write must restore the value the
  function was entered with. This build has no variable-sized allocation.
- **Returns.** A function that moves the stack pointer must restore it
  outside every block, before any `return` or branch out of the function.
  No path then returns with a frame still allocated. All 27 functions that
  move the stack pointer do so.
- **Indirect calls, tail calls and exceptions.** The analysis rejects
  `call_indirect`, `return_call` and every exception handling instruction.
  The module has no table, so it cannot contain `call_indirect`, and no
  imports, so no call leaves the module.
- **Recursion.** The analysis rejects a call path that reaches a function
  already on it. This build has none.
- **Sequential operations.** Every operation starts at `__stack_high` and
  returns with the stack pointer restored, so operations do not add up.
  The peak is the largest bound of the nine entry points. Signing in the
  package runs `keypair_internal` and then `signature_internal`, one after
  the other. A call that traps does not restore the stack pointer, and the
  package retires such an instance.

Frames, in bytes. All realign to 32 bytes unless noted.

| Function                                                      |   Size | Function                              |    Size |
| ------------------------------------------------------------- | -----: | ------------------------------------- | ------: |
| `mldsa_poly_uniform`                                          |  1,088 | `mldsa65_poly_uniform_eta_4x`         |   2,336 |
| `mldsa_poly_uniform_4x`                                       |  4,256 | `mldsa65_poly_uniform_gamma1`         |   1,024 |
| `mldsa_polyt0_pack` (below the stack pointer, no realignment) |     32 | `mldsa65_poly_uniform_gamma1_4x`      |   4,000 |
| `mldsa_shake256` (no realignment)                             |    208 | `mldsa65_poly_challenge`              |     384 |
| `mldsa44_poly_uniform_eta_4x`                                 |  1,824 | `mldsa65_polyvec_matrix_expand_eager` |     256 |
| `mldsa44_poly_challenge`                                      |    384 | `mldsa65_keypair_internal`            |  38,080 |
| `mldsa44_polyvecl_uniform_gamma1`                             |  4,000 | `mldsa65_signature_internal`          |  67,648 |
| `mldsa44_polyvec_matrix_expand_eager`                         |    256 | `mld_H65` (no realignment)            |     208 |
| `mldsa44_keypair_internal`                                    | 22,720 | `mldsa65_verify_internal`             |  40,096 |
| `mldsa44_signature_internal`                                  | 44,096 | `mldsa87_poly_uniform_eta_4x`         |   1,824 |
| `mld_H44` (no realignment)                                    |    208 | `mldsa87_poly_uniform_gamma1_4x`      |   4,000 |
| `mldsa44_verify_internal`                                     | 24,448 | `mldsa87_poly_challenge`              |     384 |
|                                                               |        | `mldsa87_keypair_internal`            |  66,752 |
|                                                               |        | `mldsa87_signature_internal`          | 106,848 |
|                                                               |        | `mld_H87` (no realignment)            |     208 |
|                                                               |        | `mldsa87_verify_internal`             |  69,024 |

Worst-case stack use per entry point, in bytes. The upstream total is
`MLD_TOTAL_ALLOC_*` from
[`mldsa_native.h`](https://github.com/pq-code-package/mldsa-native/blob/c9999d77599a9f0f0281ad745ad59a83f177b22c/mldsa/mldsa_native.h#L895-L920)
for this configuration. It counts only the large `MLD_ALLOC` buffers, so it
is lower than the bound and cannot serve as one.

| Entry point                  |   Bound | Deepest path (frame bytes)                                                                                      | Upstream total | Bound minus total |
| ---------------------------- | ------: | --------------------------------------------------------------------------------------------------------------- | -------------: | ----------------: |
| `mldsa44_keypair_internal`   |  27,232 | `mldsa44_keypair_internal` 22,720 + `mldsa44_polyvec_matrix_expand_eager` 256 + `mldsa_poly_uniform_4x` 4,256   |         22,816 |             4,416 |
| `mldsa44_signature_internal` |  48,608 | `mldsa44_signature_internal` 44,096 + `mldsa44_polyvec_matrix_expand_eager` 256 + `mldsa_poly_uniform_4x` 4,256 |         44,448 |             4,160 |
| `mldsa44_verify_internal`    |  28,960 | `mldsa44_verify_internal` 24,448 + `mldsa44_polyvec_matrix_expand_eager` 256 + `mldsa_poly_uniform_4x` 4,256    |         24,448 |             4,512 |
| `mldsa65_keypair_internal`   |  42,592 | `mldsa65_keypair_internal` 38,080 + `mldsa65_polyvec_matrix_expand_eager` 256 + `mldsa_poly_uniform_4x` 4,256   |         38,176 |             4,416 |
| `mldsa65_signature_internal` |  72,160 | `mldsa65_signature_internal` 67,648 + `mldsa65_polyvec_matrix_expand_eager` 256 + `mldsa_poly_uniform_4x` 4,256 |         68,032 |             4,128 |
| `mldsa65_verify_internal`    |  44,608 | `mldsa65_verify_internal` 40,096 + `mldsa65_polyvec_matrix_expand_eager` 256 + `mldsa_poly_uniform_4x` 4,256    |         39,872 |             4,736 |
| `mldsa87_keypair_internal`   |  71,008 | `mldsa87_keypair_internal` 66,752 + `mldsa_poly_uniform_4x` 4,256                                               |         66,848 |             4,160 |
| `mldsa87_signature_internal` | 111,104 | `mldsa87_signature_internal` 106,848 + `mldsa_poly_uniform_4x` 4,256                                            |        107,200 |             3,904 |
| `mldsa87_verify_internal`    |  73,280 | `mldsa87_verify_internal` 69,024 + `mldsa_poly_uniform_4x` 4,256                                                |         68,800 |             4,480 |

`STACK_BOUNDS` in `scripts/wasm/stack.ts` records the bounds. The deepest
path of every entry point is the matrix expansion, which samples four
polynomials at a time in `mldsa_poly_uniform_4x`.

The bound covers the module's linear stack only. It does not cover the
engine's native stack or WebAssembly locals, which the module cannot address.
It assumes that upstream code writes only inside its own frames and the
buffers it is given.

### Runtime high-water marks

`test/wasm-high-water.test.ts` runs in `pnpm test`. It instantiates the
committed module directly, without the package runtime, an instrumented build
or extra exports. It places the inputs in the workspace slots and makes each
call twice with the same arguments:

1. On a stack filled with zeros from `__stack_low` to `__stack_high`. Every
   nonzero byte in the stack after the return is residue.
2. On a stack filled with the byte `0xa5`. The lowest changed byte after the
   return is the high-water mark.

Nothing clears the stack between a return and the scan. Both calls start
from the same workspace bytes, with the output slots of a signing case
cleared. The test fails if the two calls differ in their return value or in
the key and signature bytes they write.

The inputs are the pinned Wycheproof cases for each set. The test requires
the result each case states: the public key and signature bytes for signing,
return value 0 for a valid signature and -6 (`MLD_ERR_INVALID_SIGNATURE`)
for an invalid one.

| Measured calls                                                     | ML-DSA-44 | ML-DSA-65 | ML-DSA-87 |
| ------------------------------------------------------------------ | --------: | --------: | --------: |
| `keypair_internal`, then `signature_internal`                      |        82 |       101 |        92 |
| Of these, cases that state more than one signing iteration         |        33 |        37 |        28 |
| Most signing iterations a case states                              |        39 |        44 |        31 |
| `verify_internal`, accepted                                        |        77 |        79 |        71 |
| `verify_internal`, rejected                                        |        91 |       119 |       158 |
| Cases left out because the package answers them without entering C |        16 |        16 |        16 |

The signing cases include deterministic and hedged signing, external μ and
contexts of 0 to 255 bytes. The rejected signatures include bit flips in the
challenge, in each `z` polynomial and in the hints, coefficients outside the
norm bound and malformed hint encodings. The cases left out have a seed,
public key or signature of the wrong length or a context over 255 bytes.

High-water marks, in bytes:

| Set | `keypair_internal` | `signature_internal` | `verify_internal` |
| --- | -----------------: | -------------------: | ----------------: |
| 44  |             27,232 |               48,608 |            28,960 |
| 65  |             42,592 |               72,160 |            44,608 |
| 87  |             71,008 |              111,104 |            73,280 |

Every measured value equals the static bound, so there is no discrepancy to
investigate. The test fails when a measured value exceeds its bound. It
prints a warning for a lower value or for residue. The two numbers mean
different things:

- A measured value is the lowest stack byte that some call in this run
  wrote. It says nothing about paths the run did not take or about frame
  space that no call wrote. A written byte equal to `0xa5` would go unseen.
- A bound is the lowest frame base on any call path in the linked code,
  whatever the input.

They agree here because calls of every entry point expand the matrix, which
is the deepest path, and upstream clears its buffers down to the frame base.
Not every call goes that deep: a verification that rejects an out-of-range
coefficient returns before the matrix expansion. Signing retries reuse the
frames of the first attempt and do not go deeper. The earlier candidate
measurement, with 300 random seeds per set, gave the same values.

### Stack and memory sizing

- The justified peak is the largest static bound: 111,104 bytes in
  `mldsa87_signature_internal`.
- The peak is at most 131,072 bytes (128 KiB), so the 262,144-byte
  (256 KiB) stack is accepted. It is 16-byte aligned and 2.36 times the
  peak. `checkStack` in `scripts/wasm/stack.ts` requires a 16-byte-aligned
  stack of at least twice the peak on every rebuild.
- The fixed page count follows from the actual link, not from the earlier
  probe. Static data ends at `__heap_base`, 263,376. That address is 16-byte
  aligned, so the workspace starts there without leading padding. The
  workspace ends at 263,376 + 1,061,039 = 1,324,415, including 28 bytes of
  padding between slots. That needs 21 pages (1,376,256 bytes). `checkModule`
  requires `MEMORY_PAGES` to be the smallest count that holds the workspace.
- The audit changed neither size, so the module bytes are those of the
  candidate build. The static analysis and the measurements above ran on
  these final bytes, and `pnpm run verify:wasm` reproduces them.

### Repeating the audit

Repeat the audit for every change to the upstream pin, the image digest or
tool versions, the compiler or linker flags and defines, `STACK_SIZE`,
`MEMORY_PAGES`, the workspace slots or the exports. Any such change that
alters the module fails `pnpm run verify:wasm` and the digest test.

1. Review the upstream changes between the old and the new pin, including
   licenses, `ct.h` and the allocation macros. Compare the Clang major and
   the optimization level with upstream's `ct-tests.yml` at the new pin.
   Stop for a new decision if the pairing is absent.
2. Run `pnpm run build:wasm`. It prints the frames and the worst-case path of
   each entry point. It fails, without writing the reference, when a bound
   differs from `STACK_BOUNDS` or the analysis meets a shape it does not
   accept. Review the printed paths and the new shape before you change
   `STACK_BOUNDS` or the analysis.
3. If the stack is below twice the new peak, raise `STACK_SIZE` to a
   16-byte-aligned size of at least twice the peak and set `MEMORY_PAGES` to
   the count `checkModule` reports.
4. Commit the changes to `scripts/wasm`, because a rebuild requires clean
   build inputs. Run `pnpm run build:wasm` again and repeat from step 2 until
   it passes and writes `src/generated/mldsa-wasm.ts`. Only then does the
   committed module hold the new bytes.
5. Run `pnpm exec vitest run --dir test --reporter=default wasm-high-water`.
   The reporter Vitest picks for coding agents hides the warnings of passing
   tests. Investigate every warning: a measured high-water mark below its
   bound, or a nonzero byte left in the stack. The digest test in
   `pnpm test` fails until step 6.
6. Update this record and `AUDITED_SHA256`, and commit. Then run `pnpm test`
   and reproduce the bytes with `pnpm run verify:wasm`.
7. Run the full vector suite and the release gates on the new digest.

## Reproducing on arm64 macOS

Under Podman without Rosetta, a full build took about 25 seconds. Run the
command in a foreground terminal. In a background shell job, the attached
container received a stop signal before compiling and never finished.
