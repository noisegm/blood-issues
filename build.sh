#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
BLOOD_23="${BLOOD_23:-blood}"
mkdir -p out
compiler23="$(command -v "$BLOOD_23")"
(cd tools/checkout && "$compiler23" build -o checkout)
install -m 755 tools/checkout/checkout out/checkout
ln -sf checkout out/blood-issues
echo "Ready in $PWD/out"
