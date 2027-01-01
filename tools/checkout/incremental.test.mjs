import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync, closeSync, openSync, readlinkSync, readFileSync, readdirSync, renameSync, rmSync,
  statSync, symlinkSync, truncateSync, utimesSync, writeFileSync, writeSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { BIN, lab, mountTable } from "./lab.mjs";

function trace(l) {
  const path = join(l.root, "trace.jsonl");
  l.env.GIT_TRACE2_EVENT = path;
  return (inspect) => {
    const entries = readFileSync(path, "utf8").split("\n").filter(Boolean).map(JSON.parse);
    writeFileSync(path, "");
    if (inspect) inspect(entries.filter(e => e.event === "start").map(e => e.argv));
    return entries.filter(e => e.event === "cmd_name").map(e => e.name);
  };
}

test("reviewed one-file edit reuses the snapshot without rewriting the source index", t => {
  const l = lab(t, { "a ü": "one\n", b: "two\n" });
  const commands = trace(l);
  l.ok("new", ".", "--name", "c", "--copy");
  commands();
  l.edit("a ü", "red\n");
  const first = l.ok("diff", "c", "-p");
  assert.match(first, /\+red/);
  assert.deepEqual(commands().sort(), ["add", "diff-index", "write-tree"]);
  assert.equal(l.ok("diff", "c", "-p"), first);
  assert.deepEqual(commands().filter(c => ["add", "write-tree"].includes(c)), []);
  l.put("b", "staged\n");
  l.git("add", "b");
  const before = readFileSync(join(l.src, ".git/index"));
  l.ok("apply", "c", "--dry-run");
  assert.equal(l.has("a ü"), "one\n");
  commands();
  l.ok("apply", "c");
  const calls = commands();
  assert.deepEqual(calls.filter(c => ["add", "read-tree", "write-tree", "update-index"].includes(c)), []);
  assert.deepEqual(calls, ["version", "checkout-index"]);
  assert.equal(l.has("a ü"), "red\n");
  assert.equal(l.has("b"), "staged\n");
  assert.deepEqual(readFileSync(join(l.src, ".git/index")), before);
  assert.equal(l.ok("diff", "c"), "M\ta ü");
  assert.deepEqual(JSON.parse(l.ok("--json", "apply", "c", "--dry-run")).applied, []);
  l.env.CHECKOUTS_JSON = "native";
  assert.equal(l.ok("diff", "c"), "");
});

test("an edit after review invalidates the cache, including renames, modes, links and deletions", t => {
  const l = lab(t, { a: "one\n", b: "two\n", d: "gone\n", ".gitignore": "*.log\n" });
  l.ok("new", ".", "--name", "c", "--copy");
  l.edit("a", "red\n");
  l.ok("diff", "c");
  l.edit("a", "sky\n");
  renameSync(join(l.work, "b"), join(l.work, "-b"));
  rmSync(join(l.work, "d"));
  chmodSync(join(l.work, "a"), 0o755);
  symlinkSync("a", join(l.work, "link"));
  l.edit("skip.log", "ignored");
  l.ok("apply", "c");
  assert.equal(l.has("a"), "sky\n");
  assert.equal(l.has("-b"), "two\n");
  assert.equal(l.has("link"), "sky\n");
  assert.equal(l.state().find(([p]) => p === "a")[1] & 0o100, 0o100);
  assert.equal(l.state().some(([p]) => ["b", "d", "skip.log"].includes(p)), false);
});

test("a source edit after review still conflicts and leaves the source unchanged", t => {
  const l = lab(t, { a: "base\n" });
  l.ok("new", ".", "--name", "c", "--copy");
  l.edit("a", "ours\n");
  l.ok("diff", "c");
  l.put("a", "theirs\n");
  assert.equal(l.run("apply", "c").status, 1);
  assert.equal(l.has("a"), "theirs\n");
  l.edit("a", "resolved\n");
  l.ok("apply", "c");
  assert.equal(l.has("a"), "resolved\n");
});

test("new prints only the usable path, and JSON diff carries a patch with Unicode paths", t => {
  const l = lab(t, { "file ü": "old\n" });
  const made = l.run("new", ".", "--copy", "--name", "c");
  assert.equal(made.stdout, l.work + "\n");
  assert.match(made.stderr, /c.*src/);
  assert.deepEqual(JSON.parse(l.ok("--json", "diff", "c")), { from: "base", changes: [] });
  l.edit("file ü", "new\n");
  assert.deepEqual(JSON.parse(l.ok("diff", "c", "-p", "--json")), {
    from: "base", changes: [{path: "file ü", status: "M"}],
    patch: "--- a/file ü\n+++ b/file ü\n@@ -1 +1 @@\n-old\n+new\n",
  });
});

for (const shared of [false, true]) test("three agents review and land disjoint edits concurrently" + (shared ? " on a shared mount" : ""), async t => {
  const l = lab(t, { a: "old", b: "old", c: "old" });
  const names = ["a", "b", "c"];
  function run(...args) {
    return new Promise((resolve, reject) => {
      const proc = spawn(BIN, args, { cwd: l.src, env: l.env, timeout: 90000 });
      let err = "";
      proc.stderr.on("data", b => { err += b; });
      proc.once("error", reject);
      proc.once("close", code => code === 0 ? resolve() : reject(new Error(args + ": " + err)));
    });
  }
  if (shared) l.env.CHECKOUTS_SHARED_MOUNT = "1";
  await Promise.all(names.map(n => run("new", ".", "--name", n, shared ? "--lazy" : "--copy")));
  assert.equal(l.git("remote"), names.map(n => "ovnfs/" + n).join("\n"));
  if (shared) assert.equal(mountTable().split("\n").filter(s => s.includes(l.root)).length, 1);
  for (const n of names) writeFileSync(join(l.root, "work", n, n), n);
  await Promise.all(names.map(n => run("diff", n)));
  await Promise.all(names.map(n => run("apply", n)));
  for (const n of names) assert.equal(l.has(n), n);
  if (shared) {
    await Promise.all(names.map(n => run("rm", n)));
    assert.equal(l.git("remote"), "");
  }
});

test("one active @all mount serves two independent lazy checkouts", t => {
  const l = lab(t, { a: "base\n" });
  const all = join(l.root, "all");
  const mounted = l.run("mount", "@all", all);
  if (mounted.status !== 0 && !process.env.REQUIRE_SHARED_NFS) return t.skip(mounted.stderr);
  assert.equal(mounted.status, 0, mounted.stderr);
  for (const name of ["c", "d"]) l.ok("new", ".", "--name", name, "--lazy");
  assert.equal(mountTable().split("\n").filter(s => s.includes(l.root)).length, 1);
  l.edit("a", "first\n");
  assert.equal(readFileSync(join(all, "c/a"), "utf8"), "first\n");
  assert.equal(readFileSync(join(all, "d/a"), "utf8"), "base\n");
  assert.equal(l.run("rm", "c").status, 1);
  l.ok("rm", "c", "--force");
  assert.equal(readFileSync(join(l.root, "work/d/a"), "utf8"), "base\n");
});

test("OVNFS plan groups explicit rules, ignored directories and local files", t => {
  const l = lab(t, { a: "12", b: "34", ".gitignore": "out/\n*.log\n" });
  l.put("out/i", "built");
  l.put("debug.log", "log");
  const plan = JSON.parse(l.ok("plan", ".", "--json", "--rule", "local a", "--rule", "hidden b"));
  assert.deepEqual(plan, {
    root: l.src, on: "cloud",
    lock: "sha256:a9e0f3ca367e9e0b7a573623666b2dd727b6c1fbd37bbaf7973ade962e67a5fa",
    repos: [{path: "", head: l.git("rev-parse", "HEAD"), pushed: false}],
    source: {files: 1, bytes: 11, paths: [".gitignore"]},
    origin: {files: 0, bytes: 0},
    here: {files: 1, bytes: 11, paths: [".gitignore"]},
    cache: [{root: "out"}],
    local: {files: 2, bytes: 5, paths: ["a", "debug.log"]},
    hidden: {files: 1, bytes: 2, paths: ["b"]},
    warnings: [". has no upstream; all of its files are sent from this machine"],
  });
});

test("a clean copy uses a single tracked-file enumeration", t => {
  const l = lab(t, { a: "start", b: "other" });
  const path = join(l.root, "trace.jsonl");
  l.env.GIT_TRACE2_EVENT = path;
  l.ok("new", ".", "--name", "c", "--copy");
  const rows = readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);
  const scans = rows.filter(r => r.event === "start" && r.argv.includes("ls-files") && r.argv.includes("--cached"));
  assert.equal(scans.length, 1);
  assert.equal(readFileSync(join(l.work, "a"), "utf8"), "start");
});

test("same-size edits after review cannot land the earlier contents", t => {
  const l = lab(t, { a: "one" });
  l.ok("new", ".", "--name", "c", "--copy");
  l.edit("a", "two");
  l.ok("diff", "c");
  l.edit("a", "six");
  l.ok("apply", "c");
  assert.equal(l.has("a"), "six");
});

test("automatic local copy uses one inventory for tracked and ignored paths", { skip: process.platform !== "darwin" }, t => {
  const l = lab(t, { a: "one" });
  const path = join(l.root, "trace.jsonl");
  l.env.GIT_TRACE2_EVENT = path;
  l.ok("new", ".", "--name", "c");
  const rows = readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);
  const scans = rows.filter(r => r.event === "start" && r.argv.includes("ls-files"));
  assert.equal(scans.length, 1);
  assert.ok(scans[0].argv.includes("--others") && scans[0].argv.includes("--cached"));
  assert.ok(!scans[0].argv.includes("--exclude-standard"));
  assert.ok(scans[0].argv.includes("--stage"));
  assert.ok(!rows.some(r => r.event === "cmd_name" && r.name === "add"));
  assert.equal(readFileSync(join(l.work, "a"), "utf8"), "one");
});

test("a plan lists nested repositories and removes credentials from addresses", t => {
  const l = lab(t, { a: "one" });
  l.put("child/two", "22");
  const git = (...args) => l.git("-C", "child", ...args);
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "nested");
  // Fetch a local fixture before changing the display address. No network.
  const remote = join(l.root, "child.git");
  git("clone", "-q", "--bare", join(l.src, "child"), remote);
  git("remote", "add", "origin", remote);
  git("fetch", "-q", "origin");
  git("branch", "-u", "origin/" + git("branch", "--show-current"));
  const address = new URL("https://example.invalid/team/repo.git");
  address.username = "fixture";
  address.password = "dummy";
  address.search = "?test=discard";
  git("remote", "set-url", "origin", address.href);
  const plan = JSON.parse(l.ok("--json", "plan", "."));
  assert.deepEqual(plan.repos, [
    { path: "", head: l.git("rev-parse", "HEAD"), pushed: false },
    { path: "child", head: git("rev-parse", "HEAD"), pushed: true, upstream: "origin/" + git("branch", "--show-current"), origin: "https://example.invalid/team/repo.git" },
  ]);
  assert.deepEqual(plan.source, { files: 2, bytes: 5, paths: ["a", "child/two"] });
  assert.deepEqual(plan.local, { files: 1, bytes: 0, paths: ["child/.git"] });
  assert.deepEqual(plan.here, { files: 1, bytes: 3, paths: ["a"] });
  assert.deepEqual(plan.origin, { files: 1, bytes: 2, paths: ["child/two"] });
});

test("compare full plans and JSON patches with the OVNFS binary", { skip: !process.env.OVNFS_BIN }, t => {
  const l = lab(t, { a: "1\n", b: "2\n", "file ü": "3\n", ".gitignore": "tmp/\n*.log\n" });
  const env = { HOME: l.home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1" };
  const reference = (...args) => execFileSync(process.env.OVNFS_BIN, args, {
    cwd: l.src, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60000,
  }).trimEnd();
  l.cleanup.push(() => reference("stop"));
  const compare = (...args) => assert.deepEqual(JSON.parse(l.ok("--json", ...args)), JSON.parse(reference("--json", ...args)));
  compare("plan", ".");
  l.put("tmp/build", "ignored");
  l.put("debug.log", "local");
  compare("plan", ".", "--rule", "local a", "--rule", "hidden b");
  const theirs = reference("new", ".", "--name", "c");
  assert.equal(l.ok("new", ".", "--name", "c", "--copy"), l.work);
  compare("diff", "c");
  for (const dir of [theirs, l.work]) {
    writeFileSync(join(dir, "file ü"), "edit\n");
    rmSync(join(dir, "a"));
    writeFileSync(join(dir, "z"), "added\n");
  }
  compare("diff", "c", "-p");
  l.put("child/two", "22");
  l.git("-C", "child", "init", "-q");
  l.git("-C", "child", "add", ".");
  l.git("-C", "child", "commit", "-qm", "nested");
  compare("plan", ".");
});

test("one-file apply writes different bytes even with identical size and mtime", t => {
  const l = lab(t, { a: "old\n" });
  const time = new Date("2024-02-03T04:05:06Z");
  utimesSync(join(l.src, "a"), time, time);
  l.ok("new", ".", "--name", "c", "--copy");
  l.edit("a", "new\n");
  utimesSync(join(l.work, "a"), time, time);
  assert.match(l.ok("diff", "c", "-p"), /\+new/);
  l.ok("apply", "c");
  assert.equal(l.has("a"), "new\n");
});

test("tracked edits stage only changed paths and reuse the tree between reviews", t => {
  const l = lab(t, { "src/one": "old\n", "src/two": "old\n", "other": "keep\n" });
  const commands = trace(l);
  l.ok("new", ".", "--name", "c", "--copy");
  commands();
  assert.equal(l.ok("diff", "c"), "");
  assert.deepEqual(commands(), []);
  l.edit("src/one", "new\n");
  assert.equal(l.ok("diff", "c"), "M\tsrc/one");
  const runs = readFileSync(join(l.root, "trace.jsonl"), "utf8").trim().split("\n")
    .map(JSON.parse).filter(e => e.event === "start");
  assert.deepEqual(runs.find(e => e.argv.includes("add")).argv.slice(-3), ["--renormalize", "--", "src/one"]);
  assert.deepEqual(commands(), ["add", "write-tree", "diff-tree"]);
  assert.equal(l.ok("diff", "c"), "M\tsrc/one");
  assert.deepEqual(commands(), []);
  l.edit("src/two", "two\n");
  l.edit("src/one", "one\n");
  assert.equal(l.ok("diff", "c"), "M\tsrc/one\nM\tsrc/two");
  assert.ok(!commands().includes("ls-files"));
  l.edit("src/new", "add\n");
  assert.match(l.ok("diff", "c"), /A\tsrc\/new/);
  assert.ok(commands().includes("ls-files"));
  l.ok("apply", "c");
  assert.equal(l.has("src/one"), "one\n");
  assert.equal(l.has("src/two"), "two\n");
  assert.equal(l.has("src/new"), "add\n");
});

test("tracked mode changes, atomic saves and file removal survive incremental reviews", t => {
  const l = lab(t, { "dir/sub/a": "abc", "x": "old" });
  l.ok("new", ".", "--name", "c", "--copy");
  chmodSync(join(l.work, "x"), 0o755);
  assert.equal(l.ok("diff", "c"), "M\tx");
  l.edit("dir/sub/tmp", "new");
  renameSync(join(l.work, "dir/sub/tmp"), join(l.work, "dir/sub/a"));
  assert.match(l.ok("diff", "c"), /M\tdir\/sub\/a/);
  rmSync(join(l.work, "x"));
  l.ok("apply", "c");
  assert.equal(l.has("dir/sub/a"), "new");
  assert.ok(!l.state().some(([p]) => p === "x"));
});

test("a dirty automatic copy captures the working bytes and preserves staging", { skip: process.platform !== "darwin" }, t => {
  const l = lab(t, { "src/a": "old", "src/b": "old" });
  l.put("src/a", "one");
  l.git("add", "src/a");
  l.put("src/a", "two");
  const before = readFileSync(join(l.src, ".git/index"));
  const calls = trace(l);
  l.ok("new", ".", "--name", "c");
  assert.ok(calls().includes("add"));
  assert.equal(readFileSync(join(l.work, "src/a"), "utf8"), "two");
  assert.equal(l.ok("diff", "c"), "");
  l.edit("src/a", "end");
  l.ok("apply", "c");
  assert.equal(l.has("src/a"), "end");
  assert.deepEqual(readFileSync(join(l.src, ".git/index")), before);
});

test("repeat automatic opens check source edits even with the same size and mtime", { skip: process.platform !== "darwin" }, t => {
  const files = Object.fromEntries(Array.from({length: 12}, (_, i) => ["f" + i, "old"]));
  const l = lab(t, files);
  const calls = trace(l);
  const date = new Date("2024-01-01T00:00:00Z");
  const source = join(l.src, "f3");
  utimesSync(source, date, date);
  l.ok("new", ".", "--name", "first");
  assert.ok(!calls().includes("add"));
  const cache = join(l.env.CHECKOUTS_STATE, ".verified-copy");
  assert.equal(JSON.parse(readFileSync(cache, "utf8")).stamps.length, 12);
  l.ok("new", ".", "--name", "second");
  assert.ok(!calls().includes("add"));
  l.put("f3", "new");
  utimesSync(source, date, date);
  l.ok("new", ".", "--name", "c");
  assert.ok(calls().includes("add"));
  assert.equal(readFileSync(join(l.work, "f3"), "utf8"), "new");
  assert.equal(readFileSync(join(l.env.CHECKOUTS_DIR, "first/f3"), "utf8"), "old");
  assert.equal(l.ok("diff", "c"), "");
  l.edit("f3", "end");
  l.ok("apply", "c");
  assert.equal(l.has("f3"), "end");
});

test("first JSON patch agrees with subsequent renders and hides local changes", t => {
  const l = lab(t, { "dir/space ü": "old\n", ".beads/issue": "private\n" });
  const calls = trace(l);
  l.ok("new", ".", "--name", "c", "--copy");
  calls();
  l.edit("dir/space ü", "revision\n");
  const patch = () => JSON.parse(l.ok("diff", "c", "-p", "--json"));
  const first = patch();
  assert.deepEqual(calls().sort(), ["add", "diff-index", "write-tree"]);
  assert.deepEqual(first.changes, [{path: "dir/space ü", status: "M"}]);
  assert.match(first.patch, /\+revision/);
  assert.deepEqual(patch(), first);
  l.edit(".beads/issue", "checkout only\n");
  assert.deepEqual(patch(), first);
  l.edit("dir/space ü", "newer\n");
  const last = patch();
  assert.match(last.patch, /\+newer/);
  assert.ok(!last.patch.includes("checkout only"));
  assert.deepEqual(last, patch());
});

test("apply records a new checkout commit even when it replaces the packed branch", t => {
  const l = lab(t, { a: "old\n" });
  const calls = trace(l);
  l.ok("new", ".", "--name", "c", "--copy");
  l.edit("a", "commit\n");
  l.git("-C", l.work, "add", "a");
  l.git("-C", l.work, "commit", "-qm", "in checkout");
  const tip = l.git("-C", l.work, "rev-parse", "HEAD");
  calls();
  l.ok("apply", "c");
  assert.ok(calls().includes("fetch"));
  const saved = JSON.parse(readFileSync(join(l.env.CHECKOUTS_STATE, "c", "record.json"), "utf8"));
  assert.equal(saved.snaps.at(-1).commit, tip);
  assert.equal(l.has("a"), "commit\n");
  assert.notEqual(l.git("rev-parse", "HEAD"), tip);
});

test("warm local opens reuse the verified tree and still refresh refs, settings and paths", { skip: process.platform !== "darwin" }, t => {
  const l = lab(t, { "dir/a": "first\n", b: "same\n" });
  const calls = trace(l);
  const open = name => l.ok("new", ".", "--name", name);
  open("first");
  assert.ok(calls().includes("write-tree"));
  l.ok("rm", "first");
  l.git("branch", "other");
  calls();
  open("second");
  const warm = calls();
  assert.equal(warm.filter(x => x === "ls-files").length, 1);
  assert.ok(!warm.includes("write-tree") && !warm.includes("add"), warm.join(" "));
  const second = join(l.env.CHECKOUTS_DIR, "second");
  assert.equal(l.git("-C", second, "rev-parse", "other"), l.git("rev-parse", "HEAD"));
  assert.equal(l.ok("diff", "second"), "");
  l.git("config", "user.name", "Updated identity");
  l.put("dir/new", "untracked\n");
  open("third");
  const third = join(l.env.CHECKOUTS_DIR, "third");
  assert.equal(l.git("-C", third, "config", "--local", "user.name"), "Updated identity");
  assert.equal(readFileSync(join(third, "dir/new"), "utf8"), "untracked\n");
  assert.equal(l.ok("diff", "third"), "");
});

test("a staged tree survives removal of the previous private store", { skip: process.platform !== "darwin" }, t => {
  const l = lab(t, { a: "original\n" });
  l.put("a", "staged\n");
  l.git("add", "a");
  l.ok("new", ".", "--name", "first");
  l.ok("rm", "first");
  l.ok("new", ".", "--name", "c");
  assert.equal(l.ok("diff", "c"), "");
  l.edit("a", "again\n");
  const diff = l.ok("diff", "c", "-p");
  assert.match(diff, /-staged\n\+again/);
  assert.equal(l.git("show", ":a"), "staged");
  assert.equal(l.has("a"), "staged\n");
});

test("mounted reviews reuse the upper index, patch and snapshot until the next edit", t => {
  const l = lab(t, { "dir/a": "first\n", b: "other\n" });
  const calls = trace(l);
  l.ok("new", ".", "--name", "c", "--lazy");
  const before = readFileSync(join(l.src, ".git/index"));
  l.edit("dir/a", "after\n");
  calls();
  const first = l.ok("diff", "c", "-p");
  assert.match(first, /-first\n\+after/);
  assert.deepEqual(calls(), []);
  const journal = join(l.env.CHECKOUTS_STATE, "c/git/touches");
  const touches = readFileSync(journal, "utf8").split("\0").filter(Boolean).map(JSON.parse);
  const originals = touches.filter(t => t.path === "dir/a");
  assert.equal(originals.length, 1);
  assert.equal(originals[0].oid, l.git("rev-parse", "HEAD:dir/a"));
  calls();
  assert.equal(l.ok("diff", "c", "-p"), first);
  assert.deepEqual(calls(), []);
  assert.match(JSON.parse(l.ok("diff", "c", "-p", "--json")).patch, /\+after/);
  assert.deepEqual(calls(), []);
  l.ok("apply", "c", "--dry-run");
  assert.deepEqual(calls(), ["version"]);
  assert.equal(l.has("dir/a"), "first\n");
  l.ok("apply", "c");
  assert.deepEqual(calls(), ["version", "checkout-index"]);
  assert.equal(l.has("dir/a"), "after\n");
  assert.deepEqual(readFileSync(join(l.src, ".git/index")), before);
  assert.equal(l.ok("diff", "c", "-p"), first);
  l.env.CHECKOUTS_JSON = "native";
  assert.equal(l.ok("diff", "c"), "");
  l.edit("dir/a", "again\n");
  l.ok("apply", "c");
  assert.equal(l.has("dir/a"), "again\n");
});

test("mounted apply sees a same-size edit after review and preserves source conflicts", t => {
  const l = lab(t, { a: "base\n" });
  const calls = trace(l);
  l.ok("new", ".", "--name", "c", "--lazy");
  const path = join(l.work, "a");
  const when = new Date("2024-02-01T00:00:00Z");
  l.edit("a", "left\n");
  utimesSync(path, when, when);
  assert.match(l.ok("diff", "c", "-p"), /\+left/);
  l.edit("a", "next\n");
  utimesSync(path, when, when);
  calls();
  assert.match(l.ok("diff", "c", "-p"), /\+next/);
  assert.deepEqual(calls(), []);
  l.edit("a", "last\n");
  utimesSync(path, when, when);
  l.ok("apply", "c");
  assert.equal(l.has("a"), "last\n");
  l.edit("a", "mine\n");
  l.ok("diff", "c", "-p");
  l.put("a", "real\n");
  assert.equal(l.run("apply", "c", "--atomic").status, 1);
  assert.equal(l.has("a"), "real\n");
});

test("mounted review invalidates on lower deletions, atomic replacements and local files", t => {
  const l = lab(t, { "dir/a": "old\n", b: "lower\n", ".beads/n": "private\n" });
  l.ok("new", ".", "--name", "c", "--lazy");
  l.edit("dir/a", "edit\n");
  const review = () => JSON.parse(l.ok("diff", "c", "-p", "--json"));
  const first = review();
  rmSync(join(l.work, "b"));
  const deleted = review();
  assert.ok(deleted.changes.some(c => c.status === "D" && c.path === "b"));
  assert.notDeepEqual(deleted, first);
  l.edit("dir/tmp", "replacement\n");
  renameSync(join(l.work, "dir/tmp"), join(l.work, "dir/a"));
  l.edit(".beads/n", "hidden\n");
  l.edit("dir/new", "added\n");
  const next = review();
  assert.match(next.patch, /\+replacement/);
  assert.match(next.patch, /\+added/);
  assert.ok(!next.patch.includes("hidden"));
  assert.deepEqual(next, review());
  assert.ok(!l.ok("diff", "c", "-p", "--", "dir/a").includes("added"));
  l.ok("apply", "c");
  assert.equal(l.has("dir/a"), "replacement\n");
  assert.equal(l.has("dir/new"), "added\n");
  assert.equal(l.has(".beads/n"), "private\n");
  assert.ok(!l.state().some(([p]) => p === "b"));
});

test("mounted reviews recover from index replacement and capture checkout commits", t => {
  const l = lab(t, { a: "before\n", b: "unchanged\n" });
  const calls = trace(l);
  l.ok("new", ".", "--name", "c", "--lazy");
  l.edit("a", "after\n");
  const reviewed = l.ok("diff", "c", "-p");
  const store = join(l.env.CHECKOUTS_STATE, "c", "git");
  l.git("--git-dir=" + store, "read-tree", "--empty");
  calls();
  assert.equal(l.ok("diff", "c", "-p"), reviewed);
  assert.ok(calls().includes("read-tree"));
  l.git("-C", l.work, "add", "a");
  l.git("-C", l.work, "commit", "-qm", "in mount");
  const tip = l.git("-C", l.work, "rev-parse", "HEAD");
  calls();
  l.ok("apply", "c");
  assert.ok(calls().includes("fetch"));
  const saved = JSON.parse(readFileSync(join(l.env.CHECKOUTS_STATE, "c", "record.json"), "utf8"));
  assert.equal(saved.snaps.at(-1).commit, tip);
  assert.equal(l.has("a"), "after\n");
  assert.equal(l.has("b"), "unchanged\n");
});

test("mounted opens reuse a verified lower tree and catch changed or staged bytes", t => {
  const l = lab(t, { "dir/a": "one\n", b: "other\n" });
  const calls = trace(l);
  const file = join(l.src, "dir/a");
  const when = new Date("2024-02-01T00:00:00Z");
  utimesSync(file, when, when);
  const open = () => l.ok("new", ".", "--name", "c", "--lazy");
  const close = () => l.ok("rm", "c");
  open();
  assert.ok(calls().includes("write-tree"));
  assert.equal(l.ok("diff", "c", "-p"), "");
  assert.deepEqual(calls(), []);
  close();
  calls();
  open();
  const warm = calls();
  assert.equal(warm.filter(x => x === "ls-files").length, 1);
  assert.ok(!warm.includes("write-tree") && !warm.includes("add"), warm.join(" "));
  assert.equal(readFileSync(join(l.work, "dir/a"), "utf8"), "one\n");
  close();
  l.put("dir/a", "two\n");
  utimesSync(file, when, when);
  calls();
  open();
  assert.ok(calls().includes("add"));
  assert.equal(readFileSync(join(l.work, "dir/a"), "utf8"), "two\n");
  assert.equal(l.ok("diff", "c"), "");
  close();
  l.git("add", "dir/a");
  open();
  close();
  open();
  assert.equal(readFileSync(join(l.work, "dir/a"), "utf8"), "two\n");
  l.edit("dir/a", "six\n");
  assert.match(l.ok("diff", "c", "-p"), /-two\n\+six/);
  l.ok("apply", "c");
  assert.equal(l.has("dir/a"), "six\n");
  assert.equal(l.git("show", ":dir/a"), "two");
});

test("mounted staged patches materialize on demand for filters and snapshot history", t => {
  const l = lab(t, { "dir/a": "old\n", "dir/b": "old\n" });
  const calls = trace(l);
  l.ok("new", ".", "--name", "c", "--lazy");
  l.edit("dir/a", "new\n");
  calls();
  const first = l.ok("diff", "c", "-p");
  assert.deepEqual(calls(), []);
  assert.equal(l.ok("diff", "c", "-p", "--", "dir/a"), first);
  assert.ok(!calls().includes("write-tree"));
  assert.equal(l.ok("diff", "c", "-p"), first);
  assert.deepEqual(calls(), []);
  l.edit("dir/a", "end\n");
  const final = l.ok("diff", "c", "-p");
  assert.match(final, /\+end/);
  calls();
  l.ok("apply", "c");
  const apply = calls();
  assert.deepEqual(apply.sort(), ["checkout-index", "version", "write-tree"]);
  assert.equal(l.has("dir/a"), "end\n");
  assert.equal(l.ok("diff", "c", "-p"), final);
  assert.equal(l.ok("diff", "c", "s1", "-p"), "");
});

test("mounted first review preserves literal paths and raw non-UTF-8 patch bytes", t => {
  const l = lab(t, { "a[1]": "original\n", a1: "untouched\n" });
  const calls = trace(l);
  l.ok("new", ".", "--name", "c", "--lazy");
  const bytes = Buffer.from([0x61, 0xff, 0x0a]);
  l.edit("a[1]", bytes);
  calls();
  const patch = () => execFileSync(BIN, ["diff", "c", "-p"], { cwd: l.src, env: l.env });
  const first = patch();
  assert.ok(first.includes(Buffer.concat([Buffer.from("+"), bytes])));
  assert.ok(calls().includes("write-tree"));
  assert.deepEqual(patch(), first);
  l.ok("apply", "c");
  assert.deepEqual(readFileSync(join(l.src, "a[1]")), bytes);
  assert.equal(l.has("a1"), "untouched\n");
});

test("mounted first review respects ignore files and later rule changes", t => {
  const l = lab(t, { ".gitignore": "*.log\n", a: "base\n" });
  l.ok("new", ".", "--name", "c", "--lazy");
  assert.equal(l.ok("diff", "c", "-p"), "");
  l.edit("example.log", "ignored\n");
  assert.equal(l.ok("diff", "c", "-p"), "");
  l.edit(".gitignore", "*.tmp\n");
  assert.match(l.ok("diff", "c", "-p"), /\+ignored/);
  l.ok("apply", "c");
  assert.equal(l.has("example.log"), "ignored\n");
});

test("mounted discovery refreshes refs, detached HEAD and isolated indexes", t => {
  const l = lab(t, { a: "base\n" });
  const calls = trace(l);
  const open = () => l.ok("new", ".", "--lazy", "--name", "c");
  open();
  l.ok("rm", "c");
  l.git("branch", "extra");
  l.git("checkout", "-q", "--detach");
  const id = l.git("rev-parse", "HEAD");
  calls();
  open();
  assert.deepEqual(calls().sort(), ["for-each-ref", "ls-files"]);
  assert.equal(l.git("-C", l.work, "rev-parse", "extra"), id);
  assert.equal(l.git("-C", l.work, "rev-parse", "--abbrev-ref", "HEAD"), "HEAD");
  const before = readFileSync(join(l.src, ".git/index"));
  l.edit("a", "staged in checkout\n");
  l.git("-C", l.work, "add", "a");
  assert.deepEqual(readFileSync(join(l.src, ".git/index")), before);
  assert.match(l.ok("diff", "c", "-p"), /staged in checkout/);
  assert.equal(l.run("rm", "c").status, 1);
  assert.equal(l.has("a"), "base\n");
});

test("mounted removal rechecks new writes and avoids resnapshotting a clean apply", t => {
  const l = lab(t, { a: "base\n" });
  const calls = trace(l);
  l.ok("new", ".", "--lazy", "--name", "c");
  l.edit("a", "first\n");
  l.ok("diff", "c", "-p");
  l.ok("apply", "c");
  l.edit("a", "later\n");
  assert.equal(l.run("rm", "c").status, 1);
  assert.equal(l.has("a"), "first\n");
  assert.equal(readFileSync(join(l.work, "a"), "utf8"), "later\n");
  l.ok("apply", "c");
  l.ok("drop", "s2");
  l.ok("drop", "s1");
  calls();
  l.ok("rm", "c");
  assert.deepEqual(calls(), []);
  assert.ok(!l.git("remote").split("\n").includes("ovnfs/c"));
  assert.ok(!mountTable().includes(l.work));
});

test("mounted journal coalesces writes and matches Git context before and after fallback", t => {
  const l = lab(t, { "dir/a": "start\nold\nend\n", b: "same\n" });
  const calls = trace(l);
  l.ok("new", ".", "--lazy", "--name", "c");
  l.edit("dir/a", "temporary\n");
  l.edit("dir/a", "start\nnew\nmore\nend\n");
  calls();
  const first = l.ok("diff", "c", "-p", "--json");
  assert.deepEqual(calls(), []);
  assert.equal(JSON.parse(first).patch, "--- a/dir/a\n+++ b/dir/a\n@@ -1,3 +1,4 @@\n start\n-old\n+new\n+more\n end\n");
  const state = join(l.env.CHECKOUTS_STATE, "c");
  const journal = join(state, "git/touches");
  const rows = readFileSync(journal, "utf8").split("\0").filter(Boolean).map(JSON.parse);
  assert.equal(rows.filter(r => r.path === "dir/a").length, 1);
  assert.equal(l.ok("diff", "c", "-p", "--json", "--", "dir/a"), first);
  assert.ok(!calls().includes("write-tree"));
  writeFileSync(journal, "truncated");
  l.edit("b", "changed\n");
  const again = JSON.parse(l.ok("diff", "c", "-p", "--json"));
  assert.deepEqual(again.changes.map(c => c.path), ["b", "dir/a"]);
  l.ok("apply", "c");
  assert.equal(l.has("dir/a"), "start\nnew\nmore\nend\n");
  assert.equal(l.has("b"), "changed\n");
});

test("mounted preview invalidation catches unjournaled siblings and missing logs", t => {
  const l = lab(t, { a: "old\n", b: "before\n" });
  l.ok("new", ".", "--lazy", "--name", "c");
  l.edit("a", "temp\n");
  assert.match(l.ok("diff", "c", "-p"), /\+temp/);
  const state = join(l.env.CHECKOUTS_STATE, "c");
  rmSync(join(state, "git/touches"));
  writeFileSync(join(state, "upper/b"), "sibling\n");
  l.edit("a", "final\n");
  const diff = l.ok("diff", "c", "-p");
  assert.match(diff, /\+sibling/);
  assert.match(diff, /\+final/);
  l.ok("apply", "c");
  assert.equal(l.has("a"), "final\n");
  assert.equal(l.has("b"), "sibling\n");
});

test("mounted snapshots share just the lower pack and survive drop and source loss", t => {
  const l = lab(t, { a: "initial\n", "dir/b": "other\n", stable: "unchanged\n" });
  const calls = trace(l);
  const state = l.env.CHECKOUTS_STATE;
  const retained = id => readdirSync(state).filter(x => x.startsWith(".kept-"))
    .map(x => join(state, x)).find(x => JSON.parse(readFileSync(join(x, "record.json"))).snaps[0].id === id);
  const save = (id, path, text) => {
    l.ok("new", ".", "--name", "c", "--lazy");
    l.edit(path, text);
    l.ok("diff", "c", "-p");
    l.ok("apply", "c");
    l.put(path, path === "a" ? "initial\n" : "other\n");
    calls();
    l.ok("rm", "c");
    const packs = calls().filter(name => name === "pack-objects");
    const dir = retained(id);
    const store = join(dir, "git");
    const tree = JSON.parse(readFileSync(join(dir, "record.json"))).snaps[0].tree;
    const files = join(store, "objects/pack");
    const indexes = readdirSync(files).filter(f => f.endsWith(".idx"));
    return { store, tree, packs, indexes, files };
  };
  const first = save(1, "a", "first\n");
  const second = save(2, "a", "second\n");
  const nested = save(3, "dir/b", "third\n");
  assert.equal(first.packs.length, 1);
  assert.equal(second.packs.length, 0);
  assert.equal(nested.packs.length, 0);
  assert.equal(nested.indexes.length, 1);
  const pack = first.indexes[0].replace(/\.idx$/, ".pack");
  const inode = statSync(join(first.files, pack)).ino;
  for (const item of [second, nested]) assert.equal(statSync(join(item.files, pack)).ino, inode);
  const loose = readdirSync(join(nested.store, "objects"), { recursive: true })
    .filter(name => /^[0-9a-f]{2}[/][0-9a-f]{38}$/.test(name));
  assert.equal(loose.length, 3); // blob, directory and root
  l.ok("drop", "s1");
  renameSync(join(l.src, ".git"), join(l.root, "offline"));
  for (const item of [second, nested]) {
    rmSync(join(item.store, "objects/info/alternates"));
    const show = path => l.git("--git-dir=" + item.store, "show", item.tree + ":" + path);
    assert.equal(show("a"), item === second ? "second" : "initial");
    assert.equal(show("dir/b"), item === second ? "other" : "third");
    assert.equal(show("stable"), "unchanged");
  }
});

test("mounted partial writes preserve untouched bytes and truncate preserves executable mode", t => {
  const l = lab(t, { a: "one two three\n", b: "script\n", c: "keep\n" });
  chmodSync(join(l.src, "b"), 0o755);
  l.git("add", "b");
  l.git("commit", "-qm", "executable");
  const calls = trace(l);
  l.ok("new", ".", "--lazy", "--name", "c");
  const fd = openSync(join(l.work, "a"), "r+");
  try { writeSync(fd, "TWO", 4); } finally { closeSync(fd); }
  calls();
  assert.equal(l.ok("diff", "c"), "M\ta");
  assert.deepEqual(calls(), []);
  truncateSync(join(l.work, "b"), 0);
  l.ok("apply", "c");
  assert.equal(l.has("a"), "one TWO three\n");
  assert.equal(l.has("b"), "");
  assert.ok(statSync(join(l.src, "b")).mode & 0o100);
  assert.equal(l.has("c"), "keep\n");
});

test("mounted explicit snapshots reuse prior trees and retain distinct revisions", t => {
  const l = lab(t, { a: "zero\n", b: "stable\n" });
  const calls = trace(l);
  l.ok("new", ".", "--lazy", "--name", "c");
  l.edit("a", "first\n");
  l.ok("diff", "c", "-p");
  l.ok("snap", "c");
  calls();
  l.ok("snap", "c");
  assert.deepEqual(calls(), []);
  l.edit("a", "second\n");
  l.ok("snap", "c");
  const next = calls();
  assert.ok(next.includes("add") && !next.includes("read-tree"));
  const state = l.env.CHECKOUTS_STATE;
  const trees = JSON.parse(readFileSync(join(state, "c/record.json"))).snaps.map(s => s.tree);
  assert.equal(trees[0], trees[1]);
  assert.notEqual(trees[1], trees[2]);
  l.ok("rm", "c");
  const kept = readdirSync(state).find(x => x.startsWith(".kept-"));
  const store = join(state, kept, "git");
  rmSync(join(store, "objects/info/alternates"));
  assert.equal(l.git("--git-dir=" + store, "show", trees[0] + ":a"), "first");
  assert.equal(l.git("--git-dir=" + store, "show", trees[2] + ":a"), "second");
});

test("mounted native snapshot matches Git's index, tree and loose objects", t => {
  const l = lab(t, { a: "old\n", "abc def": "unchanged\n", "ü": "more\n" });
  const calls = trace(l);
  l.ok("new", ".", "--lazy", "--name", "c");
  const content = "ø".repeat(31000) + "\n";
  l.edit("a", content);
  calls();
  assert.match(l.ok("diff", "c", "-p"), /\+ø/);
  assert.deepEqual(calls(), []);
  l.ok("apply", "c");
  assert.deepEqual(calls().sort(), ["checkout-index", "version"]);
  const state = join(l.env.CHECKOUTS_STATE, "c");
  const store = "--git-dir=" + join(state, "git");
  const tree = JSON.parse(readFileSync(join(state, "record.json"))).snaps[0].tree;
  assert.equal(l.git(store, "write-tree"), tree);
  assert.equal(l.git(store, "show", tree + ":a") + "\n", content);
  assert.equal(l.git(store, "show", tree + ":abc def"), "unchanged");
  l.git(store, "fsck", "--strict", "--no-dangling", tree);
  l.git("add", "a");
  assert.equal(l.git("write-tree"), tree);
});

test("mounted deep native trees use Git directory ordering and executable modes", t => {
  const file = "src/lib/z ü/f";
  const l = lab(t, { [file]: "old\n", "src.1": "before", src0: "after", "src/lib.a": "a", "src/lib/z/f": "z" });
  chmodSync(join(l.src, file), 0o755);
  l.git("add", file);
  l.git("commit", "-qm", "mode");
  const calls = trace(l);
  l.ok("new", ".", "--lazy", "--name", "c");
  l.edit(file, "fresh\n");
  calls();
  l.ok("diff", "c", "-p");
  l.ok("apply", "c");
  assert.deepEqual(calls().sort(), ["checkout-index", "version"]);
  const state = join(l.env.CHECKOUTS_STATE, "c");
  const store = "--git-dir=" + join(state, "git");
  const tree = JSON.parse(readFileSync(join(state, "record.json"))).snaps[0].tree;
  l.git(store, "fsck", "--strict", "--no-dangling", tree);
  l.git("add", file);
  assert.equal(l.git("write-tree"), tree);
  assert.equal(l.git(store, "write-tree"), tree);
});

test("mounted cursor advances over rewrites and new tracked siblings without resetting the index", t => {
  const l = lab(t, { "dir/a": "one\n", "dir/b": "two\n", c: "three\n" });
  const calls = trace(l);
  l.ok("new", ".", "--lazy", "--name", "c");
  const store = join(l.env.CHECKOUTS_STATE, "c/git");
  let cursor = 0;
  for (const [path, value] of [["dir/a", "left"], ["dir/a", "right"], ["dir/b", "next"], ["c", "last"]]) {
    l.edit(path, value + "\n");
    calls();
    const patch = l.ok("diff", "c", "-p");
    assert.ok(patch.includes("+" + value));
    const names = calls();
    assert.ok(!names.includes("read-tree"), names.join(" "));
    if (path === "dir/a") assert.deepEqual(names, []);
    const review = JSON.parse(readFileSync(join(store, "review.json")));
    assert.ok(review.cursor > cursor);
    const log = readFileSync(join(store, "touches"));
    assert.equal(review.cursor, log.length);
    const rows = log.subarray(cursor).toString().split("\0").filter(Boolean).map(JSON.parse);
    assert.equal(rows[0].offset, cursor);
    assert.ok(rows.some(row => row.path === path));
    cursor = review.cursor;
  }
  l.ok("apply", "c");
  assert.equal(l.has("dir/a"), "right\n");
  assert.equal(l.has("dir/b"), "next\n");
  assert.equal(l.has("c"), "last\n");
});

test("mounted automatic listing survives sibling removal and same-name reuse", async t => {
  const l = lab(t, { a: "original\n" });
  l.env.CHECKOUTS_SHARED_MOUNT = "1";
  const state = l.env.CHECKOUTS_STATE;
  const shared = join(state, "serve/shared");
  const open = name => l.ok("new", ".", "--lazy", "--name", name);
  const first = open("c");
  const second = open("other");
  const key = name => "." + JSON.parse(readFileSync(join(state, name, "record.json"))).id + "-" + name;
  const target = readlinkSync(first);
  assert.equal(target, join(shared, key("c")));
  assert.equal(readlinkSync(second), join(shared, key("other")));
  assert.equal(execFileSync(BIN, ["source"], { cwd: first, env: l.env, encoding: "utf8" }).trim(), l.src);
  l.edit("a", "different\n");
  assert.equal(readFileSync(join(second, "a"), "utf8"), "original\n");
  assert.match(l.ok("diff", "c", "-p"), /\+different/);
  l.ok("rm", "c", "--force");
  assert.equal(open("c"), first);
  assert.notEqual(readlinkSync(first), target);
  assert.equal(readFileSync(join(first, "a"), "utf8"), "original\n");
  assert.equal(readFileSync(join(second, "a"), "utf8"), "original\n");
  l.ok("rm", "other");
  l.ok("rm", "c");
  const pending = () => readdirSync(state).filter(x => x.startsWith(".removed-"));
  for (let i = 0; i < 100 && pending().length; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(pending(), []);
});
