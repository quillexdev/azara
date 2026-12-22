#!/usr/bin/env bash
# Builds the engine for a release and writes two files to the output folder:
# azara_engine and the verdict.json of docs/05 section 7.
#
#   bash engine/rust/build-release.sh <output folder>
#
# The attester pins the SHA-256 of the program, so a commit has to give the same
# bytes on every computer. The compiler is pinned in rust-toolchain.toml and links
# the program itself, every build starts from nothing, and neither the paths nor
# the settings of the computer reach the compiler.
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "usage: bash engine/rust/build-release.sh <output folder>" >&2
  exit 2
fi
mkdir -p "$1"
output=$(cd "$1" && pwd)
cd "$(dirname "${BASH_SOURCE[0]}")"
crate=$PWD
vectors=$(cd ../vectors && pwd)

if [ -n "$(git status --porcelain -- "$crate" "$vectors")" ]; then
  echo "the engine has changes without a commit, so the verdict could not name its source" >&2
  exit 1
fi
commit=$(git rev-parse HEAD)

build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
target=x86_64-unknown-linux-musl
program=$build/$target/release/azara_engine

# Variables such as RUSTFLAGS or CARGO_PROFILE_RELEASE_OVERFLOW_CHECKS would change
# the program without a trace, so the tools only get the ones they need.
clean() {
  env -i PATH="$PATH" HOME="${HOME:-/}" CARGO_TARGET_DIR="$build" CARGO_ENCODED_RUSTFLAGS="${flags:-}" \
    ${CARGO_HOME:+"CARGO_HOME=$CARGO_HOME"} ${RUSTUP_HOME:+"RUSTUP_HOME=$RUSTUP_HOME"} "$@"
}

# The sources of the standard library are only on some computers. The last line
# gives them the name that the compiler uses where they are missing.
library=$(clean rustc --print sysroot)/lib/rustlib/src/rust
release=$(clean rustc -vV | sed -n 's/^commit-hash: //p')
separator=$'\x1f'
flags="-Clinker=rust-lld"
flags+="$separator--remap-path-prefix=$build=/build"
flags+="$separator--remap-path-prefix=$crate=/azara/engine/rust"
flags+="$separator--remap-path-prefix=$library=/rustc/$release"

clean cargo build --release --locked --target "$target"
cp "$program" "$build/azara_engine"

# The verdict calls every property tested. These are the tests, and they run on
# the same target. The second part uses the very file that is released.
clean cargo test --release --locked --target "$target"
for ledger in "$vectors"/V*.ledger; do
  "$build/azara_engine" <"$ledger" | cmp - "${ledger%.ledger}.result"
done

install -m 755 "$build/azara_engine" "$output/azara_engine"
sha256=$(sha256sum "$output/azara_engine" | cut -d ' ' -f 1)
cat >"$output/verdict.json" <<EOF
{
  "level": "rust",
  "engineSha256": "$sha256",
  "sourceCommit": "$commit",
  "rattleCommit": null,
  "axioms": [],
  "provedAt": null,
  "properties": [
    { "id": "P1", "statement": "Payouts never exceed the pool", "status": "tested" },
    { "id": "P2", "statement": "Without a minimum payout, rounding leaves less than one unit per weighted account in the pool", "status": "tested" },
    { "id": "P3", "statement": "Every payout follows the published formula exactly", "status": "tested" },
    { "id": "P4", "statement": "Every recipient is listed once, in rising order, comes from the ledger and is not excluded", "status": "tested" },
    { "id": "P5", "statement": "Every proof verifies against the root", "status": "tested" },
    { "id": "P6", "statement": "The same ledger always gives the same bytes", "status": "tested" }
  ]
}
EOF
echo "$sha256  $output/azara_engine"
