# SPEC: _spec/ml-webgpu-policy.puml
# shellcheck shell=bash
: "${tools:?}" "${jobs:?}" "${root:?}"
source_dir="$tools/../webgpu"
command -v bun >/dev/null || fail 'Bun is required to export the StarChess policy'
wasm="$TVM_HOME/web/dist/wasm"
make -C "$TVM_HOME/web" -j"$jobs" dist/wasm/wasm_runtime.bc dist/wasm/tvmjs_support.bc
make -C "$MLC_LLM_SOURCE_DIR/web" -j"$jobs" dist/wasm/mlc_wasm_runtime.bc
mkdir -p starchess
em++ -std=c++17 -O3 -emit-llvm -c -Wno-ignored-attributes \
  -I"$TVM_HOME" -I"$TVM_HOME/include" -I"$TVM_HOME/3rdparty/tvm-ffi/include" \
  -I"$TVM_HOME/3rdparty/tvm-ffi/3rdparty/dlpack/include" -I"$TVM_HOME/3rdparty/dmlc-core/include" \
  "$source_dir/policy.cc" -o starchess/policy.bc
em++ -std=c++17 -O3 --no-entry -sWASM_BIGINT=1 -sSTANDALONE_WASM=1 -sALLOW_MEMORY_GROWTH=1 \
  -sERROR_ON_UNDEFINED_SYMBOLS=0 -sTOTAL_MEMORY=160MB \
  "$wasm/wasm_runtime.bc" "$wasm/tvmjs_support.bc" "$MLC_LLM_SOURCE_DIR/web/dist/wasm/mlc_wasm_runtime.bc" \
  starchess/policy.bc -o starchess/policy.wasm
bun --no-env-file --no-install "$source_dir/export.ts" "$root/starchess"
