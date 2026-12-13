#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

jar=${TLA2TOOLS_JAR:-tla2tools.jar}
if [[ ! -f "$jar" ]]; then
  echo "error: TLA+ tools jar not found at '$jar'. Set TLA2TOOLS_JAR=/path/to/tla2tools.jar" >&2
  exit 1
fi

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

check() {
  java -XX:+UseParallelGC -cp "$jar" tlc2.TLC -workers 1 -fp 0 -metadir "$scratch/$(basename "$2" .cfg)" -config "$2" "$1.tla"
}

reject() {
  local model=$1 guard=$2 invariant=$3
  sed "s/Guard$guard = TRUE/Guard$guard = FALSE/" "$model.cfg" > "$scratch/$guard.cfg"
  if check "$model" "$scratch/$guard.cfg" > "$scratch/$guard.log" 2>&1; then
    echo "The model accepted a disabled $guard guard" >&2
    exit 1
  fi
  if ! grep -F "Invariant $invariant is violated" "$scratch/$guard.log"; then
    cat "$scratch/$guard.log"
    exit 1
  fi
}

check SpaceActivity SpaceActivity.cfg
check ThreadActivity ThreadActivity.cfg
if [[ ${1:-} == --mutants ]]; then
  reject SpaceActivity Age VisibleIsFresh
  reject SpaceActivity Revision VisibleIsCurrent
  reject ThreadActivity Wait WaitIsWorking
  reject ThreadActivity Unavailable UnavailableCountsZero
  reject ThreadActivity Report ReportedWorkIsVisible
  reject ThreadActivity AuthScreen UnconfirmedBlockRequiresScreen
fi
