# Blood Issues

Private working copies, snapshots, diffs and reviewed merges for local coding tasks.

Part of **[Stencil\[O-\]](https://github.com/noisegm/stencil-o)** · Source preview · Independent Blood port of [ovnfs](https://github.com/stencil-hq/ovnfs)

## Help us reach full parity

People and coding agents are welcome here. Can you make two tiny working copies produce different diffs? A two-file Git repository is a great first contribution. A bug report, a failing test or a small fix is enough to get started.

[Report a difference](https://github.com/noisegm/blood-issues/issues/new?template=parity.md) · [Find an issue](https://github.com/noisegm/blood-issues/issues) · [Send a pull request](CONTRIBUTING.md)

## Install

This installs `checkout` on Apple Silicon Macs (macOS 15 or later) and on Linux. It needs Git 2.50 or later. You need no compiler.

```sh
curl -fsSL https://raw.githubusercontent.com/noisegm/stencil-o/main/install.sh | sh -s -- blood-issues
```

Then run `checkout --help`. Run the same line to update. See [what the installer does](https://github.com/noisegm/stencil-o#install) and how to remove it.

## Build

Blood 0.0.30 and Git 2.50 or later. Start with copy mode on macOS or Linux. Mounts require additional host support. Get the pinned compiler from [Blood releases](https://github.com/anomalyco/blood/releases). Run commands from the repository root. The first build may fetch locked dependencies.

Blood Issues provides the `checkout` program used by [ompulse](https://github.com/noisegm/ompulse). It handles filesystem checkouts. GitHub issue automation is a separate project.

```sh
bash build.sh
export PATH="$PWD/out:$PATH"
checkout --help
checkout new . --copy --name demo
checkout diff demo --patch
```

Edit the copy printed by `checkout new`. Inspect the diff and run `checkout apply demo --dry-run` before deciding whether to apply it. The executable is also available as `blood-issues`. See the [checkout guide](tools/checkout/README.md) for snapshots, transports and mount requirements.

## Compatibility

Plain `checkout new` and `checkout fork` print the path on stdout. Diagnostics go to stderr. For example, use `dir=$(checkout new . --copy --name demo)` in scripts.

The default CLI follows OVNFS 0.2.6 for the local checkout lifecycle. `--json` works before or after the verb. Snapshots use `s1`-style IDs and numeric inputs still work. Use `snap --wait` for the tree ID. A real apply keeps a snapshot. After apply, `diff` still compares to the original checkout. Use `apply --dry-run` to see what remains to write.

Run `checkout plan . --json` to inspect the source, upstream, cache, local and hidden file groups. To compare directly against ovnfs 0.2.6, set `OVNFS_BIN` to the absolute path of that executable and follow the [test guide](tools/checkout/README.md#validating-checkout-changes).

The default `grep --json` output includes match counts, the number of files searched, context lines and limit information. `glob --json` includes entry types, optional size and time metadata, total matches and truncation. Run the comparison tests with `OVNFS_BIN` set to ovnfs 0.2.6.

Use `CHECKOUTS_JSON=native` for the previous listing, snapshot, plan, diff, apply, search and status behavior, including numeric snapshot output and the previous apply history policy. The `serve` diagnostics, `diff --stat` and branch workflows remain Blood extensions. See the [compatibility guide](tools/checkout/README.md#compatibility-and-history) and [validation instructions](tools/checkout/README.md#validating-checkout-changes).

By default, any unresolved merge conflict keeps all proposed changes out of the source. For ovnfs behavior, run `checkout apply demo --merge` or set `checkout config set apply merge`. This writes clean changes and text conflict markers to the source.

Explicit paths take precedence over `CHECKOUTS_DIR` and `CHECKOUTS_STATE`, then `OVNFS_MOUNT` and `OVNFS_STATE`, then settings. Use separate directories for each implementation. Existing ovnfs state is not converted. Both `checkout --json version` and `checkout version --json` return the four ovnfs fields. The version identifies this port and the Go version is empty. Scripts using the former `toolchain` field should use plain `checkout version` to identify the Blood compiler. Windows drive mounts require WSL.

The [component manual](tools/checkout/README.md) includes optional integrations from the original development environment. Those programs and services are separate from this source release.

## License and attribution

Blood Issues is free software under the [GNU Affero General Public License, version 3 or later](LICENSE). If you pass on a changed version, or let others use one over a network, you must offer them its complete source under the same license. We also ask you to [send your changes back](CONTRIBUTING.md#take-something-give-something-back) as a pull request.

Earlier versions, whose LICENSE file is the [MIT License](licenses/mit-earlier.txt), stay available under it. See [NOTICE](NOTICE) for attribution. [Third-party components](licenses/) keep their original terms. This independent port is unaffiliated with the upstream project.
