#!/usr/bin/env bash
# Run from the same WSL distribution that built the bundle.
set -euo pipefail
if [[ $# != 1 || -z ${WSL_DISTRO_NAME:-} || ! -f $1 ]]; then
  echo "Usage from WSL: bash windows/smoke-wsl.sh /mnt/c/path/to/checkout.exe" >&2
  exit 2
fi
launcher=$(realpath "$1")
export CHECKOUT_WSL_DISTRO="$WSL_DISTRO_NAME"
export WSLENV="CHECKOUT_WSL_DISTRO/w${WSLENV:+:$WSLENV}"
root=$(mktemp -d /tmp/checkout-wsl.XXXXXXXX)
trap 'rm -rf -- "$root"' EXIT
src="$root/source files"
git init -q "$src"
printf 'base\n' > "$src/a"
git -C "$src" add a
git -C "$src" -c user.name=fixture -c user.email=t@example.invalid commit -qm base
checkout_wsl() {
  "$launcher" --state "$root/state" --mount "$root/work" "$@"
}
view=$(checkout_wsl new "$src" --copy --name c)
[[ $view == "$root/work/c" ]]
printf 'edit\n' > "$view/a"
checkout_wsl --json diff c -p | node -e '
  const assert = require("node:assert/strict");
  const diff = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  assert.deepEqual(diff.changes, [{ path: "a", status: "M" }]);
  assert.match(diff.patch, /\+edit/);
'
checkout_wsl apply c --dry-run
[[ $(cat "$src/a") == base ]]
checkout_wsl apply c
cmp "$view/a" "$src/a"
checkout_wsl rm c
echo 'Windows launcher and WSL copy, review and apply passed'
