#!/usr/bin/env bash
# SPEC: _spec/ml-infrastructure.puml
set -euo pipefail
cd "$(dirname "$0")/../../.."
case "${1:-}" in
  build) args=(build --locked -p chess-coach-policy-io --bins --example initial-record) ;;
  test) args=(test --locked --workspace --all-targets) ;;
  *) echo 'Usage: bash tooling/ml/infra/rust.sh build|test' >&2; exit 2 ;;
esac
if ! command -v rustc >/dev/null || ! command -v cargo >/dev/null; then
  root=$(realpath -m "${MLC_ROOT:-.cache/ml/mlc}")
  if [[ ! -O $root || $(stat -c %a "$root") != 700 || ! -f $root/.downloaded ||
        -L $root/env || -L $root/env/bin || -L $root/env/bin/rustc || -L $root/env/bin/cargo ||
        ! -x $root/env/bin/rustc || ! -x $root/env/bin/cargo ]]; then
    echo 'Install Rust 1.95+ and Cargo or provision the private MLC environment with pnpm ml:mlc:download.' >&2
    exit 1
  fi
  export PATH="$root/env/bin:$PATH"
fi
export CARGO_HOME="$PWD/.cache/ml/infra/cargo"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-4}" CARGO_PROFILE_DEV_DEBUG="${CARGO_PROFILE_DEV_DEBUG:-0}"
export RAYON_NUM_THREADS="${RAYON_NUM_THREADS:-2}" RUST_TEST_THREADS="${RUST_TEST_THREADS:-2}"
rustc --version
cargo --version
exec cargo "${args[@]}"
