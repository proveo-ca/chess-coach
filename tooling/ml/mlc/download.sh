# SPEC: _spec/ml-mlc-provisioning.puml
# shellcheck shell=bash
fetch() {
  local url=$1 path=$2 hash=$3
  if [[ ! -f $path ]]; then
    curl -q --fail --location --silent --show-error --retry 3 --proto '=https' "$url" -o "$path.part"
    verify_sha "$hash" "$path.part"
    mv "$path.part" "$path"
  else
    verify_sha "$hash" "$path"
  fi
}

checkout() {
  local directory=$1 origin=$2 commit=$3
  if [[ ! -d $directory/.git ]]; then
    git init -q "$directory"
    git -C "$directory" remote add origin "$origin"
  fi
  if ! git -C "$directory" rev-parse --verify HEAD >/dev/null 2>&1; then
    git -C "$directory" fetch --depth 1 "$origin" "$commit"
    git -C "$directory" checkout --detach "$commit"
  fi
  revision "$directory" "$commit"
}

fetch https://github.com/mamba-org/micromamba-releases/releases/download/2.10.0-0/micromamba-linux-64 bin/micromamba "$mamba_sha"
chmod +x bin/micromamba
if [[ ! -e env/conda-meta/history ]]; then
  bin/micromamba --no-rc create -y --prefix "$root/env" --file "$tools/conda-linux-64.lock"
fi
verify_env
env_run python -m pip install --no-index --require-hashes --only-binary=:all: -r "$tools/wheels-linux-64.lock"

checkout mlc-llm https://github.com/mlc-ai/mlc-llm.git "$mlc_rev"
git -C mlc-llm submodule update --init --depth 1 --jobs "$jobs" --recursive
cat >Cargo.toml <<'TOML'
[workspace]
members = ["mlc-llm/3rdparty/tokenizers-cpp/rust"]
resolver = "2"
TOML
cp "$tools/tokenizers.lock" Cargo.lock
env_run cargo fetch --locked

checkout emsdk https://github.com/emscripten-core/emsdk.git "$sdk_rev"
sdk_base=https://storage.googleapis.com/webassembly/emscripten-releases-builds
release=9d106be887796484c4aaffc9dc45f48a8810f336
mkdir -p emsdk/downloads
fetch "$sdk_base/deps/node-v16.20.0-linux-x64.tar.xz" emsdk/downloads/node-v16.20.0-linux-x64.tar.xz \
  dff21020b555cc165a1ac36da7d4f6c810b35409c94e00afc51d5d370aae47ae
fetch "$sdk_base/linux/$release/wasm-binaries.tar.xz" "emsdk/downloads/$release-wasm-binaries.tar.xz" \
  52338cca556002251e5e7d738adb1870d14331ddf463e613af02028b64e05a82
export EMSDK_KEEP_DOWNLOADS=1
env_run ./emsdk/emsdk install 3.1.56
env_run ./emsdk/emsdk activate 3.1.56

model=https://huggingface.co/NAKSTStudio/chess-gemma-commentary/resolve/213c50a408d640c1c20abc8d298c8929534487f6
while read -r hash path; do
  fetch "$model/${path#gemma/}" "$path" "$hash"
done <"$tools/gemma.sha256"
