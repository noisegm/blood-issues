"""Paired, phase-synchronized mounted checkout benchmark on macOS."""

import argparse
import errno
import json
import os
import platform
import shutil
import subprocess
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from statistics import median
from time import perf_counter_ns as now
from time import sleep

ap = argparse.ArgumentParser(description=__doc__)


def binary(value):
    return str(Path(value).resolve(strict=True))


ap.add_argument("ovnfs", type=binary)
ap.add_argument("current", type=binary)
ap.add_argument(
    "--baseline", type=binary, help="Earlier Blood build with retained snapshots"
)
ap.add_argument(
    "--baseline-shared",
    action="store_true",
    help="Run the earlier build with a shared mount as well",
)
ap.add_argument("--rounds", type=int, default=8)
ap.add_argument("--agents", type=int, default=1)
ap.add_argument("--flat", action="store_true")
ap.add_argument("--rewrite", action="store_true")
ap.add_argument("--out", type=Path, required=True)
a = ap.parse_args()
if not __debug__ or platform.system() != "Darwin":
    ap.error("Use macOS with Python assertions enabled")
if not 0 < a.agents <= 256 or a.rounds < 1:
    ap.error("Use 1–256 agents and at least one round")
a.out = a.out.absolute()
if a.out.exists() or not a.out.parent.is_dir():
    ap.error("Choose a new result file in an existing directory")
bins = {"ovnfs": a.ovnfs, "private": a.current, "shared": a.current}
a.modes = ["ovnfs", "private", "shared"]
if a.baseline:
    bins["baseline"] = a.baseline
    a.modes.insert(1, "baseline")
if a.baseline_shared:
    if not a.baseline:
        ap.error("--baseline-shared needs --baseline")
    bins["baseline-shared"] = a.baseline
    a.modes.insert(2, "baseline-shared")
SHARED = ("shared", "baseline-shared")
root = Path(tempfile.mkdtemp(dir="/private/tmp", prefix="bmatch-"))
src = root / "repo"
src.mkdir()
result = {
    "host": platform.platform(),
    "agents": a.agents,
    "files": 256,
    "flat": a.flat,
    "rewrite": a.rewrite,
    "modes": a.modes,
    "rounds": a.rounds,
    "trials": [],
    "freezes": [],
    "errors": [],
    "versions": {},
    "startup_ms": {},
}


def save():
    a.out.write_text(json.dumps(result, indent=2) + "\n")


def ms(start):
    return round((now() - start) / 1e6, 3)


def run(mode, *args, check=True, trace=None):
    home = root / mode
    home.mkdir(exist_ok=True)
    env = {
        "PATH": os.environ["PATH"],
        "HOME": str(home),
        "USER": os.getenv("USER", "test"),
        "TMPDIR": str(root),
        "GIT_CONFIG_NOSYSTEM": "1",
    }
    if mode in ("baseline", "private", *SHARED):
        env.update(
            CHECKOUTS_STATE=str(home / "state"), CHECKOUTS_DIR=str(home / "views")
        )
    if mode in SHARED:
        env["CHECKOUTS_SHARED_MOUNT"] = "1"
    if trace:
        env["GIT_TRACE2_EVENT"] = str(trace)
    p = subprocess.run(
        [bins.get(mode, mode), *args],
        cwd=src,
        env=env,
        capture_output=True,
        text=True,
        timeout=90,
        check=False,
    )
    if check and p.returncode:
        raise RuntimeError(
            (mode, args, p.returncode, p.stderr[:400].replace(str(root), "<tmp>"))
        )
    return p.stdout.strip()


# What runs now, for the freezes below.
running = ["setup", 0, ""]
finished = threading.Event()


def watch():
    """Opens a file no checkout has anything to do with, and notes when that hangs."""
    with tempfile.NamedTemporaryFile(dir="/private/tmp", prefix="bwatch-") as file:
        while not finished.wait(0.01):
            during = list(running)
            start = now()
            os.close(os.open(file.name, os.O_RDONLY))
            if ms(start) >= 250:
                result["freezes"].append([*during, *running, ms(start)])


def path(i):
    return f"f{i}" if a.flat else f"src/pkg{i % 16}/f{i}"


def content(i):
    return f"{i}-" + "x" * 2048 + "\n"


def batch(mode, r, pool, trace=False):
    run("git", "update-index", "--refresh")
    row = {
        "mode": mode,
        "trial": r,
        "trace": trace,
        "load": os.getloadavg()[0],
        "individual": {},
    }
    agents = range(a.agents)
    names = [f"b{r}a{i}" for i in agents]

    def phase(key, fn):
        gate = threading.Barrier(a.agents + 1, timeout=30)

        def one(i):
            gate.wait()
            start = now()
            value = fn(i)
            return value, ms(start)

        pending = [pool.submit(one, i) for i in agents]
        running[:] = [mode, r, key]
        start = now()
        gate.wait()
        values = [p.result() for p in pending]
        row[key] = ms(start)
        row["individual"][key] = [v[1] for v in values]
        return [v[0] for v in values]

    def cli(key, cmd):
        def one(i):
            log = root / f"{mode}-{key}-{i}.trace" if trace else None
            return run(mode, *cmd(names[i]), trace=log)

        answers = phase(key, one)
        if trace:
            log = root / f"{mode}-{key}-0.trace"
            events = (
                [json.loads(line) for line in log.read_text().splitlines()]
                if log.exists()
                else []
            )
            row[key + "_git"] = [e["name"] for e in events if e["event"] == "cmd_name"]
        return answers

    views = [
        Path(x.splitlines()[-1])
        for x in cli(
            "new",
            lambda n: (
                ["new", ".", "--name", n] + ([] if mode == "ovnfs" else ["--lazy"])
            ),
        )
    ]
    targets = []
    for i, v in enumerate(views):
        assert (
            root in v.parents
            and v.name == names[i]
            and v.stat().st_dev != src.stat().st_dev
        ), v
        if mode in SHARED:
            target = v.readlink()
            assert (
                target.parent == root / mode / "state/serve/shared"
                and target.name.endswith("-" + names[i])
            )
            targets.append(target)
        if mode in ("private", "baseline"):
            assert not v.is_symlink()
    values = phase("read", lambda i: (views[i] / path(i)).read_text())
    assert values == [content(i) for i in agents]
    for step in range(1 + int(a.rewrite)):
        replacement = [f"changed-{r}-{i}-{step}\n" for i in agents]
        phase(
            "edit" if not step else "rewrite",
            lambda i, data=replacement: (views[i] / path(i)).write_text(data[i]),
        )
        patches = cli("diff" if not step else "rediff", lambda n: ["diff", n, "-p"])
        for i in agents:
            assert (
                "+" + replacement[i].strip() in patches[i]
                and "-" + content(i).strip() in patches[i]
            ), (mode, names[i], patches[i][-100:])
            assert (src / path(i)).read_text() == content(i)
    cli("apply", lambda n: ["apply", n])
    for i in agents:
        assert (src / path(i)).read_text() == replacement[i], (
            "lost update",
            mode,
            names[i],
        )
    for i in agents:
        (src / path(i)).write_text(content(i))
    cli("remove", lambda n: ["rm", n])
    start = now()
    state = root / mode / "state"

    def pending():
        return (
            [x.name for x in state.iterdir() if x.name.startswith(".removed-")]
            if mode != "ovnfs"
            else []
        )

    def visible():
        return [v.name for v in views if os.path.lexists(v)]

    row["visible_at_return"] = visible()
    row["queued_at_return"] = pending() if mode != "ovnfs" else None
    row["drain_ms"] = None
    row["disappear_ms"] = None
    while True:
        if row["drain_ms"] is None and mode != "ovnfs" and not pending():
            row["drain_ms"] = ms(start)
        if row["disappear_ms"] is None and not visible():
            row["disappear_ms"] = ms(start)
        if row["disappear_ms"] is not None and (
            mode == "ovnfs" or row["drain_ms"] is not None
        ):
            break
        if ms(start) >= 2000:
            break
        sleep(0.002)
    if mode != "ovnfs":
        assert not pending() and not visible()
        assert all(not (state / n).exists() for n in names)
        if mode in SHARED:
            row["stale_handles"] = 0

            def exports():
                remaining = []
                for i, target in enumerate(targets):
                    try:
                        target.stat()
                        remaining.append(names[i])
                    except FileNotFoundError:
                        pass
                    except OSError as exc:
                        if exc.errno != errno.ESTALE:
                            raise
                        row["stale_handles"] += 1
                        remaining.append(names[i])
                return remaining

            row["exports_still_visible"] = exports()
            while exports() and ms(start) < 2000:
                sleep(0.01)
            row["export_disappear_ms"] = None if exports() else ms(start)
        assert (
            len([x for x in state.iterdir() if x.name.startswith(".kept-")])
            == (r + 1) * a.agents
        )
        assert not run("git", "remote").strip()
    assert not run("git", "diff", "--name-only", "HEAD")
    row["total"] = round(sum(row[k] for k in row["individual"]), 3)
    row["through_apply"] = round(row["total"] - row["remove"], 3)
    result["trials"].append(row)
    save()
    print(
        mode,
        r,
        *[row[k] for k in row["individual"]],
        "total",
        row["total"],
        "visible",
        len(row["visible_at_return"]),
        "drain",
        row["drain_ms"],
        flush=True,
    )


watcher = threading.Thread(target=watch)
watcher.start()
try:
    result["git"] = run("git", "--version")
    run("git", "init", "-q")
    for i in range(256):
        f = src / path(i)
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(content(i))
    run("git", "add", ".")
    run(
        "git",
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=t@example.invalid",
        "commit",
        "-qm",
        "fixture",
    )
    for mode in a.modes:
        result["versions"][mode] = json.loads(run(mode, "--json", "version"))
        start = now()
        if mode == "ovnfs":
            run(mode, "start")
        else:
            run(mode, "serve", "start")
        result["startup_ms"][mode] = ms(start)
    with ThreadPoolExecutor(a.agents) as pool:
        for r in range(a.rounds + 2):
            shift = r % len(a.modes)
            order = a.modes[shift:] + a.modes[:shift]
            if r and (r - 1) // len(a.modes) % 2:
                order.reverse()
            for mode in order:
                try:
                    batch(mode, r, pool, r > a.rounds)
                except Exception as e:
                    result["errors"].append(
                        {
                            "mode": mode,
                            "r": r,
                            "error": str(e).replace(str(root), "<tmp>")[:400],
                        }
                    )
                    raise
finally:
    finished.set()
    watcher.join()
    for mode in a.modes:
        try:
            run(mode, "stop", check=False)
        except (OSError, subprocess.SubprocessError) as e:
            print("stop failed", mode, type(e).__name__)
    save()
    sleep(1)
    if str(root) not in subprocess.check_output(["/sbin/mount"], text=True):
        shutil.rmtree(root)
    else:
        print("still mounted", root)


timed = [row for row in result["trials"] if row["trial"] > 0 and not row["trace"]]
print("Phase medians in milliseconds (batch wall time)")
print("phase", *a.modes, "shared vs OVNFS, paired")
for phase in [*timed[0]["individual"], "through_apply", "total"]:
    groups = {m: [r[phase] for r in timed if r["mode"] == m] for m in a.modes}
    paired = [
        100 * (current / reference - 1)
        for current, reference in zip(groups["shared"], groups["ovnfs"])
    ]
    print(
        phase,
        *(round(median(groups[m]), 2) for m in a.modes),
        f"{median(paired):+.1f}%",
    )
for mode in a.modes:
    group = [row for row in timed if row["mode"] == mode]
    print(
        mode,
        "worst batch (ms)",
        max(r["total"] for r in result["trials"] if r["mode"] == mode),
        "phases over a second",
        sum(
            r[k] > 1000
            for r in result["trials"]
            if r["mode"] == mode
            for k in r["individual"]
        ),
        "freezes of another file begun during it",
        sum(f[0] == mode for f in result["freezes"]),
        "paths still visible on return",
        sum(len(r["visible_at_return"]) for r in group),
    )
    if mode != "ovnfs":
        print(
            mode,
            "median removal including drain (ms)",
            round(median(r["remove"] + r["drain_ms"] for r in group), 2),
        )
