# SPEC: _spec/ml-mlc-provisioning.puml
# shellcheck shell=bash
export CARGO_NET_OFFLINE=true PIP_NO_INDEX=1 HF_HUB_OFFLINE=1
if [[ -e output ]]; then
  node "$tools/verify.mjs" output "$lock_id"
  echo "Reusing $root/output"
  return
fi

if ! env/bin/python -m pip show apache-tvm-ffi >/dev/null 2>&1; then
  env_run python -m pip install --no-deps --no-build-isolation "$TVM_HOME/3rdparty/tvm-ffi"
fi
build_native() {
  local src=$1
  shift
  env_run cmake -G Ninja -S "$src" -B "$src/build" -DCMAKE_BUILD_TYPE=Release \
    -DUSE_CUDA=OFF -DCMAKE_CXX_FLAGS_RELEASE="-O1 -DNDEBUG" -DCMAKE_C_FLAGS_RELEASE="-O1 -DNDEBUG" "$@"
}
build_native "$TVM_HOME" -DUSE_LLVM="$root/env/bin/llvm-config" -DUSE_LIBBACKTRACE=OFF -DUSE_CCACHE=OFF
env_run cmake --build "$TVM_HOME/build" --parallel "$jobs" --target tvm tvm_runtime
build_native "$MLC_LLM_SOURCE_DIR"
env_run cmake --build "$MLC_LLM_SOURCE_DIR/build" --parallel "$jobs" --target mlc_llm mlc_llm_module
make -C "$MLC_LLM_SOURCE_DIR/web" -j"$jobs" dist/wasm/mlc_wasm_runtime.bc
make -C "$TVM_HOME/web" -j"$jobs" dist/wasm/wasm_runtime.bc dist/wasm/tvmjs_support.bc dist/wasm/webgpu_runtime.bc

export PYTHONPATH=$TVM_HOME/python:$MLC_LLM_SOURCE_DIR/python
export TVM_LIBRARY_PATH=$TVM_HOME/build MLC_LIBRARY_PATH=$MLC_LLM_SOURCE_DIR/build
export LD_LIBRARY_PATH=$TVM_LIBRARY_PATH:$MLC_LIBRARY_PATH:$root/env/lib
mlc() { env/bin/python -m mlc_llm "$@"; }
mlc --help >/dev/null
mkdir -p output.partial
mlc gen_config ./gemma --quantization q0f32 --conv-template gemma_instruction \
  --context-window-size 2048 --prefill-chunk-size 2048 --max-batch-size 1 -o ./output.partial
mlc convert_weight ./gemma --device cpu --quantization q0f32 -o ./output.partial
mlc compile ./output.partial/mlc-chat-config.json --device webgpu -o ./output.partial/gemma-3-270m-q0f32-webgpu.wasm
node "$tools/verify.mjs" output.partial "$lock_id" --record
mv -T output.partial output
echo "Compiled Gemma reference model in $root/output"
