import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { BIN, lab, mountTable } from "./lab.mjs";

function trace(l) {
  const path = join(l.root, "trace.jsonl");
  l.env.GIT_TRACE2_EVENT = path;
  return () => {
    const entries = readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);
    writeFileSync(path, "");
    return entries.filter(e => e.event === "cmd_name").map(e => e.name);
  };
}

test("reviewed one-file edit reuses the snapshot without rewriting the source index", t => {
  const l = lab(t, { "a ü": "one\n", b: "two\n" });
  const commands = trace(l);
  l.ok("new", ".", "--name", "c", "--copy");
  commands();
  l.edit("a ü", "red\n");
  assert.match(l.ok("diff", "c", "-p"), /\+red/);
  commands();
  assert.match(l.ok("diff", "c", "-p"), /\+red/);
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

test("three agents review and land disjoint edits concurrently", async t => {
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
  await Promise.all(names.map(n => run("new", ".", "--name", n, "--copy")));
  for (const n of names) writeFileSync(join(l.root, "work", n, n), n);
  await Promise.all(names.map(n => run("diff", n)));
  await Promise.all(names.map(n => run("apply", n)));
  for (const n of names) assert.equal(l.has(n), n);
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

test("automatic local copy checks ignored paths just once", { skip: process.platform !== "darwin" }, t => {
  const l = lab(t, { a: "one" });
  const path = join(l.root, "trace.jsonl");
  l.env.GIT_TRACE2_EVENT = path;
  l.ok("new", ".", "--name", "c");
  const rows = readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(rows.filter(r => r.event === "start" && r.argv.includes("--ignored")).length, 1);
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
