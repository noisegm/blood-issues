# Mounted checkout benchmark

From this directory on macOS, use Python 3.9 or newer, Git 2.50 or newer, OVNFS 0.2.6 and a Blood checkout binary. Set `PATH` so both binaries find the same Git. The benchmark creates real local NFS mounts under an isolated temporary directory and retains snapshots until teardown.

```sh
python3 mounted.py "$(command -v ovnfs)" ../checkout --out /tmp/one.json
python3 mounted.py "$(command -v ovnfs)" ../checkout --agents 4 --out /tmp/four.json
```

Choose new output filenames. Use `--flat` for a flat tree or `--rewrite` to edit and review the same file twice. Pass `--baseline /path/to/older/checkout` to include a previous build supporting lazy mounts and retained snapshots, and `--baseline-shared` to run that build with a shared mount too.

While it runs, the benchmark keeps opening a file that belongs to no checkout. When that takes 250 ms or longer, `freezes` records the mode, trial and phase at its start and end, and how long it took. This tells a machine on which every `open` hangs, as with some virus scanners, from a slow checkout.

Each trial uses 256 tracked files of about 2 KiB each. Agents start each phase together, edit distinct files and apply to the same repository. The runner checks the original read, generated patch, isolation, every applied edit, retained Blood checkouts and removal. It restores the original bytes before timing removal. It checks for remaining mounts before deleting temporary data.

Each phase runs until the last agent finishes. The total sums phase times through removal, excluding verification, fixture restoration, server startup and cleanup polling. The first run warms the servers and packs. A final diagnostic run captures CLI Git commands from the first agent. Both are excluded from medians. The paired percentage compares shared Blood with OVNFS in each round. Negative values mean shorter times for Blood.

Check `visible_at_return`, `drain_ms` and `export_disappear_ms` separately. The public checkout, retired local tree and cached NFS target can disappear at different times. A missing observation after two seconds is recorded as null. The mount itself stays up for reuse. OVNFS has no equivalent observable Blood cleanup queue.

## Results of 2027-01-01

Three runs of 20 rounds for each number of agents, all modes in turn in every round, on one Mac (macOS 26, a virus scanner running, the disk nearly full). "Before" is commit `5a6d4e4`, "after" is `3a4f63b`. Medians are over 60 timed batches, in milliseconds. The worst batch and the batches with a phase over a second count all 66. Every edit was checked and no batch failed.

| Agents | Mode | New | Diff | Apply | Remove | Remove and drain | Total | Paired with OVNFS | Worst batch | Batches over 1 s | Freezes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | OVNFS | 82.6 | 22.5 | 44.7 | 11.7 | | 188.2 | | 6,938 | 2 | 0 |
| 1 | private, before | 50.7 | 6.0 | 34.2 | 19.9 | 29.2 | 127.8 | -20.7% | 18,064 | 1 | 0 |
| 1 | private, after | 53.5 | 6.7 | 34.6 | 16.6 | 21.8 | 124.4 | -27.0% | 6,739 | 1 | 0 |
| 1 | shared, before | 28.9 | 6.3 | 34.4 | 10.1 | 13.9 | 106.9 | -37.4% | 11,208 | 1 | 0 |
| 1 | shared, after | 29.2 | 6.4 | 35.6 | 10.6 | 14.6 | 107.5 | -31.0% | 505 | 0 | 0 |
| 4 | OVNFS | 122.0 | 33.5 | 57.2 | 20.7 | | 269.7 | | 3,212 | 1 | 0 |
| 4 | private, before | 88.1 | 12.5 | 105.0 | 53.1 | 53.5 | 290.1 | +13.1% | 17,408 | 1 | 0 |
| 4 | private, after | 94.9 | 14.1 | 108.0 | 55.9 | 56.4 | 304.7 | +15.5% | 1,380 | 0 | 0 |
| 4 | shared, before | 66.9 | 14.0 | 105.4 | 26.4 | 30.8 | 282.6 | +1.7% | 32,514 | 10 | 6 |
| 4 | shared, after | 62.6 | 14.6 | 103.6 | 30.2 | 30.8 | 254.9 | -1.1% | 4,442 | 2 | 0 |

The change is in the stalls of shared mounts, not in the medians. Two things caused them. The server waited up to five seconds for each client to answer a recall, one after the other, mostly after a removal. And it opened a file that was just edited to answer a read of it, while every `open` on the machine hung, most likely because the virus scanner was waiting to read that same file through the mount.

A few batches over a second remain in every mode but shared with one agent and private with four, OVNFS included. The first `open` of a file can still be held up. With four agents `apply` takes about twice as long as with OVNFS.

See [the annotated reading list](readings.csv) for engineering posts, design references and papers on Git capture, incremental journals, snapshots, filesystem performance and concurrency.
