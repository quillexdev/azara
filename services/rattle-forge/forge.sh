#!/usr/bin/env bash
# Builds the Rattle compiler, then the Azara engine with it.
#
#   bash forge.sh          build whatever is still missing
#   bash forge.sh check    only report whether this machine is able to
#
# Every finished step leaves a marker in $FORGE_DIR, so a restarted container
# continues where the last one stopped. Exit code 3 means that the machine is too
# small, and nothing was started.
set -Eeuo pipefail

RATTLE_COMMIT=3237c1496bb7566637d2bacf51c67d8c984d4e56
FORGE_DIR=${FORGE_DIR:-/forge}
ENGINE_DIR=${ENGINE_DIR:-/opt/azara/engine/rattle}
MIN_MEMORY_GB=20 # the documentation asks for 32, and from 20 on one attempt is worth it
MIN_DISK_GB=40
TOO_SMALL=3

mkdir -p "$FORGE_DIR"/{logs,done,src,toolchain,artifacts}

say() { echo "$(date -u +%FT%TZ) $*"; }

# Runs a step once. Its output goes to the log, because a healthy build can be
# silent for an hour.
once() {
  local name=$1
  shift
  if [ -e "$FORGE_DIR/done/$name" ]; then
    say "$name: already done"
    return
  fi
  say "$name: started, log in $FORGE_DIR/logs/$name.log"
  if ! "$@" >"$FORGE_DIR/logs/$name.log" 2>&1; then
    say "$name: failed"
    tail -n 40 "$FORGE_DIR/logs/$name.log"
    exit 1
  fi
  touch "$FORGE_DIR/done/$name"
  say "$name: done"
}

# The memory this container may use, which is often less than the machine has.
memory_gb() {
  local machine limit
  machine=$(($(awk '/^MemTotal:/ { print $2 }' /proc/meminfo) / 1024 / 1024))
  limit=$(cat /sys/fs/cgroup/memory.max 2>/dev/null || echo max)
  if [ "$limit" != max ] && [ $((limit / 1024 ** 3)) -lt "$machine" ]; then
    machine=$((limit / 1024 ** 3))
  fi
  echo "$machine"
}

check_machine() {
  local memory disk flag problems=()
  memory=$(memory_gb)
  disk=$(df --output=avail -BG "$FORGE_DIR" | tail -n 1 | tr -dc 0-9)
  say "cores: $(nproc), memory: $memory GB, free disk: $disk GB"
  [ "$memory" -ge "$MIN_MEMORY_GB" ] || problems+=("$memory GB of memory, needs at least $MIN_MEMORY_GB")
  [ "$disk" -ge "$MIN_DISK_GB" ] || [ -e "$FORGE_DIR/done/bootstrap" ] ||
    problems+=("$disk GB of free disk, needs at least $MIN_DISK_GB")
  for flag in avx2 bmi2 fma; do
    grep -qw "$flag" /proc/cpuinfo || problems+=("the processor has no $flag")
  done
  [ ${#problems[@]} -eq 0 ] && return
  say "this machine cannot build Rattle:"
  printf '  %s\n' "${problems[@]}"
  exit "$TOO_SMALL"
}

fetch_source() {
  rm -rf "$FORGE_DIR/src/rattle"
  git init --quiet "$FORGE_DIR/src/rattle"
  cd "$FORGE_DIR/src/rattle"
  git remote add origin https://github.com/anthropics/rattle
  git fetch --depth 1 origin "$RATTLE_COMMIT"
  git checkout --quiet --detach FETCH_HEAD
  [ "$(git rev-parse HEAD)" = "$RATTLE_COMMIT" ]
}

bootstrap() {
  (cd "$FORGE_DIR/src/rattle/antt" && rustup target add x86_64-unknown-linux-musl)
  cd "$FORGE_DIR/src/rattle/rattle"
  ./bootstrap.sh
}

try_compiler() {
  cd "$FORGE_DIR/src/rattle/rattle"
  [ "$(echo hello | bazel run --spawn_strategy=local //tests/programs/cat)" = hello ]
  install build/rattle "$FORGE_DIR/toolchain/rattle"
  (cd "$FORGE_DIR/toolchain" && sha256sum rattle >rattle.sha256)
}

# Bazel remembers earlier results, and a verdict only counts from a clean build.
build_engine() {
  cd "$ENGINE_DIR"
  bazel clean --expunge
  bazel build --spawn_strategy=local //azara_engine
  cp -rL bazel-bin/azara_engine "$FORGE_DIR/artifacts/"
}

check_machine
[ "${1:-build}" = check ] && exit 0
once source fetch_source
once bootstrap bootstrap
once compiler try_compiler
if [ -e "$ENGINE_DIR/MODULE.bazel" ]; then
  once "engine-$(cd "$ENGINE_DIR" && find . -type f | sort | xargs sha256sum | sha256sum | cut -c1-16)" build_engine
else
  say "there is no Rattle engine in this image yet, only the compiler was built"
fi
