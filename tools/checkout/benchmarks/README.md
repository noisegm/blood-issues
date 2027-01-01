# Mounted checkout benchmark

From this directory on macOS, use Python 3.9 or newer, Git 2.50 or newer, OVNFS 0.2.6 and a Blood checkout binary. Set `PATH` so both binaries find the same Git. The benchmark creates real local NFS mounts under an isolated temporary directory and retains snapshots until teardown.

```sh
python3 mounted.py "$(command -v ovnfs)" ../checkout --out /tmp/one.json
python3 mounted.py "$(command -v ovnfs)" ../checkout --agents 4 --out /tmp/four.json
```

Choose new output filenames. Use `--flat` for a flat tree or `--rewrite` to edit and review the same file twice. Pass `--baseline /path/to/older/checkout` to include a previous build supporting lazy mounts and retained snapshots.

Each trial uses 256 tracked files of about 2 KiB each. Agents start each phase together, edit distinct files and apply to the same repository. The runner checks the original read, generated patch, isolation, every applied edit, retained Blood checkouts and removal. It restores the original bytes before timing removal. It checks for remaining mounts before deleting temporary data.

Each phase runs until the last agent finishes. The total sums phase times through removal, excluding verification, fixture restoration, server startup and cleanup polling. The first run warms the servers and packs. A final diagnostic run captures CLI Git commands from the first agent. Both are excluded from medians. The paired percentage compares shared Blood with OVNFS in each round. Negative values mean shorter times for Blood.

Check `visible_at_return`, `drain_ms` and `export_disappear_ms` separately. The public checkout, retired local tree and cached NFS target can disappear at different times. A missing observation after two seconds is recorded as null. The mount itself stays up for reuse. OVNFS has no equivalent observable Blood cleanup queue.

See [the annotated reading list](readings.csv) for engineering posts, design references and papers on Git capture, incremental journals, snapshots, filesystem performance and concurrency.
