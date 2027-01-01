#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
BLOOD_30="${BLOOD_30:-blood}"
mkdir -p out
compiler="$(command -v "$BLOOD_30")" || { echo "Blood 0.0.30 required. Set BLOOD_30 to its absolute path." >&2; exit 1; }
if [[ $compiler != /* ]]; then compiler="$PWD/$compiler"; fi
(cd tools/checkout && "$compiler" build -o checkout)
install -m 755 tools/checkout/checkout out/checkout
ln -sf checkout out/blood-issues
echo "Ready in $PWD/out"
