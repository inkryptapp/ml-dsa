#!/usr/bin/env bash
# Builds the embedded ML-DSA WebAssembly module inside the pinned WASI SDK
# image. scripts/wasm/main.ts runs it in a fresh container: the upstream tree
# arrives as a tar (git archive) on stdin and the linked module leaves as raw
# bytes on stdout. The tool versions go to stderr, where main.ts checks them.
# See docs/wasm-build.md.
#
# Required environment: STACK_SIZE and MEMORY_PAGES, which main.ts passes from
# scripts/wasm/module.ts.
set -euo pipefail

: "${STACK_SIZE:?}" "${MEMORY_PAGES:?}"

bin=/opt/wasi-sdk/bin
{
  "$bin/clang" --version
  "$bin/wasm-ld" --version
  cat /opt/wasi-sdk/VERSION
} >&2

work=$(mktemp -d)
cd "$work"
mkdir mldsa-native out
tar -x -C mldsa-native

cflags=(
  --target=wasm32-unknown-unknown -std=c99 -ffreestanding -O3
  -mcpu=mvp -mbulk-memory-opt -fno-lto -Imldsa
  -DMLD_CONFIG_MULTILEVEL_BUILD
  -DMLD_CONFIG_NAMESPACE_PREFIX=mldsa
  -DMLD_CONFIG_CORE_API_ONLY
  -DMLD_CONFIG_NO_RANDOMIZED_API
  -DMLD_CONFIG_CUSTOM_MEMCPY -Dmld_memcpy=__builtin_memcpy
  -DMLD_CONFIG_CUSTOM_MEMSET -Dmld_memset=__builtin_memset
  -DMLD_CONFIG_NO_ASM_VALUE_BARRIER
)

(
  cd mldsa-native
  "$bin/clang" "${cflags[@]}" -DMLD_CONFIG_PARAMETER_SET=44 \
    -DMLD_CONFIG_MULTILEVEL_WITH_SHARED -c mldsa/mldsa_native.c -o ../out/mldsa44.o
  "$bin/clang" "${cflags[@]}" -DMLD_CONFIG_PARAMETER_SET=65 \
    -DMLD_CONFIG_MULTILEVEL_NO_SHARED -c mldsa/mldsa_native.c -o ../out/mldsa65.o
  "$bin/clang" "${cflags[@]}" -DMLD_CONFIG_PARAMETER_SET=87 \
    -DMLD_CONFIG_MULTILEVEL_NO_SHARED -c mldsa/mldsa_native.c -o ../out/mldsa87.o
)

exports=()
for level in 44 65 87; do
  for fn in keypair_internal signature_internal verify_internal; do
    exports+=("--export=mldsa${level}_${fn}")
  done
done

memory=$((MEMORY_PAGES * 65536))
"$bin/wasm-ld" --fatal-warnings --no-entry --export-memory --stack-first \
  -z "stack-size=$STACK_SIZE" \
  "--initial-memory=$memory" "--max-memory=$memory" \
  "${exports[@]}" --export=__stack_low --export=__stack_high --export=__heap_base \
  out/mldsa44.o out/mldsa65.o out/mldsa87.o -o out/mldsa.wasm

cat out/mldsa.wasm
