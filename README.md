# Blood Issues

Private working copies, snapshots, diffs and reviewed merges for local coding tasks.

Part of **[Stencil\[O-\]](https://github.com/noisegm/stencil-o)** · Source preview · Independent Blood port of [ovnfs](https://github.com/stencil-hq/ovnfs)

## Build

Blood 0.0.23 and Git 2.50 or later. Start with copy mode on macOS or Linux. Mounts require additional host support. Get the pinned compiler from [Blood releases](https://github.com/anomalyco/blood/releases). Run commands from the repository root. The first build may fetch locked dependencies.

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

By default, any unresolved merge conflict keeps all proposed changes out of the source. Use `CHECKOUTS_DIR` and `CHECKOUTS_STATE` to choose locations. The JSON schema and platform support differ from ovnfs. Windows drive mounts require WSL.

The [component manual](tools/checkout/README.md) includes optional integrations from the original development environment. Those programs and services are separate from this source release.

## License and attribution

The first-party code is released under the [MIT License](LICENSE). See [NOTICE](NOTICE) for attribution. [Third-party notices](licenses/) retain their original terms. This independent port is unaffiliated with the upstream project.
