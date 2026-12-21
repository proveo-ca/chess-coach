#!/usr/bin/env bash
# SPEC: _spec/ml-mlc-provisioning.puml, _spec/ml-webgpu-policy.puml
set -euo pipefail
umask 077
export LC_ALL=C
fail() { printf 'MLC: %s\n' "$*" >&2; exit 1; }
usage() { fail 'usage: mlc.sh check [--ready] | download | run | policy'; }

case "$*" in
  check|'check --ready'|download|run|policy) ;;
  *) usage ;;
esac

tools=$(cd "$(dirname "$0")" && pwd -P)
root=$(realpath -m "${MLC_ROOT:-$tools/../../../.cache/ml/mlc}")
jobs=${MLC_JOBS:-4}
[[ $root =~ ^/[a-zA-Z0-9_./-]+$ ]] || fail 'choose a dedicated MLC_ROOT without spaces or shell metacharacters'
[[ $jobs =~ ^[1-9][0-9]?$ ]] || fail 'MLC_JOBS must be an integer from 1 to 99'
[[ $(uname -sm) == 'Linux x86_64' ]] || fail 'the dependency locks target Linux x86_64'
for tool in curl git sha256sum awk flock tar xz node getconf findmnt; do
  command -v "$tool" >/dev/null || fail "missing host command $tool"
done
glibc=$(getconf GNU_LIBC_VERSION) || fail 'glibc 2.39 or newer required'
[[ $(printf '%s\n' 'glibc 2.39' "$glibc" | sort -V | head -n1) == 'glibc 2.39' ]] || fail 'glibc 2.39 or newer required'
node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 18 ? 1 : 0)' || fail 'Node 18 or newer required'

mlc_rev=5e9f6805419a6050e3752092bfafaaf2c568ea9c
sdk_rev=e10826f9196bb0e704014af2252ef58fb4ba261b
mamba_sha=443d1d661dae658b6759b11202ab3f914678e4a0fff571d27c0d574182d1b520
lock_id=$(cd "$tools" && { printf '%s\n' "$mlc_rev" "$sdk_rev" "$mamba_sha"; sha256sum -- *.lock gemma.sha256; } | sha256sum | cut -d' ' -f1)
marker="$root/.mlc-workspace"
private_root() {
  [[ -d $root && ! -L $root && -O $root && $(stat -c %a "$root") == 700 ]] ||
    fail 'use a dedicated, privately owned MLC_ROOT with mode 0700'
  local path
  for path in "$root"/* "$root"/.mlc-workspace "$root"/.downloaded "$root"/env/bin "$root"/bin/micromamba; do
    [[ ! -L $path ]] || fail "refusing symlink in workspace: $path"
  done
}
if [[ -e $root ]]; then
  private_root
  if [[ -f $marker ]]; then
    [[ $(cat "$marker") == "$lock_id" ]] || fail 'dependency pins changed, choose a fresh MLC_ROOT'
  elif [[ -n $(ls -A "$root") ]]; then
    fail 'refusing to use a nonempty unmanaged directory, choose a dedicated MLC_ROOT'
  fi
fi
volume=$root
while [[ ! -d $volume ]]; do volume=$(dirname "$volume"); done
[[ -w $volume && -x $volume ]] || fail "cannot write to $volume"
options=$(findmnt -no OPTIONS -T "$volume")
[[ ,$options, != *,noexec,* ]] || fail 'choose an executable volume for MLC_ROOT'
avail=$(df -Pk "$volume" | awk 'END {print $4}')
inodes=$(df -Pi "$volume" | awk 'END {print $4}')
budget=16
files=160000
if [[ -f $root/.downloaded ]]; then
  budget=6
  files=30000
  if [[ -d $root/output && $1 != policy ]]; then budget=0; files=0; fi
elif [[ -f $marker ]]; then
  cached_kib=$(du -skx "$root" | cut -f1)
  cached_files=$(du --inodes -sx "$root" | cut -f1)
  budget=$((16 - (cached_kib + 1048575) / 1048576))
  files=$((160000 - cached_files))
  if (( budget < 6 )); then budget=6; fi
  if (( files < 30000 )); then files=30000; fi
fi
printf 'MLC_ROOT=%s\n' "$root"
df -hP "$volume"
printf '%s free inodes, %s CPUs, %s MiB RAM, %s build jobs\n' "$inodes" "$(nproc)" "$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)" "$jobs"
if (( budget > 0 )); then
  printf 'Provisioning allowance: %s GiB free on this volume\n' "$budget"
else
  echo 'Cached output present. No build space reserved.'
fi
(( avail >= budget * 1024 * 1024 )) || fail "insufficient disk space, set MLC_ROOT on a volume with $budget GiB free"
if [[ $inodes =~ ^[0-9]+$ ]] && (( inodes < files )); then
  fail "insufficient inodes, allow $files"
fi
if [[ ! -f $root/.downloaded && $1 != download ]]; then
  [[ $* == check ]] || fail 'dependencies missing, run download first'
  echo 'Host preflight passed. Run download to provision the compiler.'
  exit 0
fi

mkdir -p "$root"
private_root
cd "$root"
exec 9<.
flock -n 9 || fail 'another MLC command holds this workspace'
for name in "${!PIP_@}" "${!PYTHON@}" "${!EMSDK@}" "${!EMCC_@}" "${!CARGO_@}"; do
  unset "$name"
done
unset LD_LIBRARY_PATH EM_CONFIG EM_CACHE EM_PORTS VIRTUAL_ENV CONDA_PREFIX RUSTFLAGS
export TMP=$root/tmp TEMP=$root/tmp
export HOME=$root/home TMPDIR=$root/tmp XDG_CACHE_HOME=$root/cache
export XDG_CONFIG_HOME=$root/home/.config XDG_DATA_HOME=$root/home/.local/share
export HF_HOME=$root/cache/huggingface TORCH_HOME=$root/cache/torch TORCH_EXTENSIONS_DIR=$root/cache/torch-extensions
export MAMBA_ROOT_PREFIX=$root/mamba CARGO_HOME=$root/cargo PIP_CACHE_DIR=$root/pip-cache
export PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_CONFIG_FILE=/dev/null PYTHONNOUSERSITE=1
export TVM_FFI_DISABLE_TORCH_C_DLPACK=1 TVM_NUM_THREADS=$jobs OMP_NUM_THREADS=$jobs OPENBLAS_NUM_THREADS=1
export CMAKE_BUILD_PARALLEL_LEVEL=$jobs CARGO_BUILD_JOBS=$jobs EMCC_CORES=$jobs
export MLC_LLM_SOURCE_DIR=$root/mlc-llm TVM_HOME=$root/mlc-llm/3rdparty/tvm
export TVM_SOURCE_DIR=$TVM_HOME
env_run() { bin/micromamba --no-rc run --prefix "$root/env" "$@"; }
verify_sha() { printf '%s  %s\n' "$1" "$2" | sha256sum -c --quiet -; }
verify_env() {
  bin/micromamba --no-rc list --prefix "$root/env" --explicit --sha256 |
    grep '^https' | sort | cmp - <(grep '^https' "$tools/conda-linux-64.lock" | sort) ||
    fail 'compiler environment differs from the lock, choose a fresh MLC_ROOT'
}
revision() {
  [[ $(git -C "$1" rev-parse HEAD) == "$2" ]] || fail "wrong source revision in $1"
  git -C "$1" diff --quiet HEAD -- || fail "modified sources in $1"
}

if [[ $1 == download && ! -f .downloaded ]]; then
  printf '%s\n' "$lock_id" >"$marker"
  mkdir -p bin home tmp gemma
  source "$tools/download.sh"
fi

verify_sha "$mamba_sha" bin/micromamba
verify_env
revision mlc-llm "$mlc_rev"
revision emsdk "$sdk_rev"
git -C mlc-llm submodule status --recursive | awk '/^[-+U]/ {exit 1}' || fail 'missing or mismatched submodules'
sha256sum --quiet -c "$tools/gemma.sha256"
cmp "$tools/tokenizers.lock" Cargo.lock
export PATH="$root/env/bin:$root/emsdk/upstream/emscripten:$PATH" EM_CONFIG=$root/emsdk/.emscripten
env/bin/python --version
env/bin/python -m pip check
installed=$(env/bin/python -m pip list --format freeze | tr '[:upper:]_' '[:lower:]-' | sort)
required=$(sed -E 's|.*/||;s/-/==/;s/-.*$//;s/%2B/+/g' "$tools/wheels-linux-64.lock" |
  tr '[:upper:]_' '[:lower:]-' | sort)
missing=$(comm -23 <(echo "$required") <(echo "$installed"))
[[ -z $missing ]] || fail "missing or mismatched Python wheels: $missing"
env/bin/llvm-config --version
[[ $(env/bin/llvm-config --targets-built) == *WebAssembly* ]] || fail 'LLVM lacks WebAssembly'
[[ $(emcc --version) == *' 3.1.56 '* ]] || fail 'expected Emscripten 3.1.56'
env_run cargo metadata --offline --locked --format-version 1 >/dev/null
echo 'WebGPU compiler dependencies ready.'
if [[ $1 == download ]]; then
  touch .downloaded
elif [[ $1 == policy ]]; then
  source "$tools/policy.sh"
elif [[ $1 == run ]]; then
  source "$tools/run.sh"
elif [[ -d output ]]; then
  node "$tools/verify.mjs" output "$lock_id"
fi
du -sh .
