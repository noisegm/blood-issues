import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { lab } from "./lab.mjs";

test("plan groups whole directories once, preserves cache roots and bounds samples", t => {
  const l = lab(t, { ".gitignore": "*.log\n", "sub/note": "yes" });
  for (const name of ["local", "hidden", "cached"]) {
    l.put(name + "/one", "one");
    l.put(name + "/two", "two");
  }
  for (let i = 0; i < 24; i++) l.put(`log-${i}.log`, "x");
  const plan = JSON.parse(l.ok("plan", "sub", "--json", "--rule", "local local/",
    "--rule", "hidden hidden/", "--rule", "cache cached/"));
  assert.equal(plan.root, l.src);
  assert.deepEqual(plan.repos, [{path: "", pushed: false, head: l.git("rev-parse", "HEAD")}]);
  assert.deepEqual(plan.source, {files: 2, bytes: 9, paths: [".gitignore", "sub/note"]});
  assert.deepEqual(plan.here, plan.source);
  assert.deepEqual(plan.origin, {files: 0, bytes: 0});
  assert.deepEqual(plan.cache, [{root: "cached"}]);
  assert.deepEqual(plan.hidden, {files: 1, bytes: 0, paths: ["hidden"]});
  assert.equal(plan.local.files, 25);
  assert.equal(plan.local.bytes, 24);
  assert.equal(plan.local.paths.length, 20);
  assert.equal(plan.local.paths[0], "local");
  assert.deepEqual(plan.warnings, [". has no upstream; all of its files are sent from this machine"]);
});

test("plan does not advertise a configured remote without branch tracking", t => {
  const l = lab(t, {a: "a\n"});
  l.git("remote", "add", "origin", join(l.root, "local-remote"));
  const plan = JSON.parse(l.ok("--json", "plan", "."));
  assert.equal(plan.repos[0].origin, undefined);
  assert.equal(plan.repos[0].pushed, false);
  assert.equal(plan.warnings.length, 1);
});

test("full plan JSON agrees with ovnfs across repository and rule changes", {
  skip: !process.env.OVNFS_BIN,
}, t => {
  const l = lab(t, {a: "a\n", b: "b\n", "sub/note": "x"}, false);
  const env = {HOME: l.home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1"};
  const opts = {env, cwd: l.src, timeout: 60000, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]};
  const compare = (...args) => {
    const argv = ["--json", "plan", ...args];
    const original = execFileSync(process.env.OVNFS_BIN, argv, opts);
    assert.deepEqual(JSON.parse(l.ok(...argv)), JSON.parse(original), args.join(" "));
  };
  l.cleanup.push(() => spawnSync(process.env.OVNFS_BIN, ["stop"], opts));
  compare(".");
  l.git("init", "-q");
  compare(".");
  l.put(".gitignore", "*.log\ndist/\nnode_modules/\n");
  l.git("add", ".");
  l.git("commit", "-qm", "base");
  compare("./sub");
  l.put("dist/x", "ignored");
  l.put("node_modules/pkg/main.js", "ignored");
  l.put("run.log", "local");
  l.put(".o2/ovnfs.yml", "cache:\n  dist:\n    rebuild: make dist\n    key: [b]\n");
  l.put("local/x", "private");
  l.put("hid/file", "hidden");
  l.put("cached/data", "generated");
  const remote = join(l.root, "up.git");
  l.git("clone", "-q", "--bare", l.src, remote);
  l.git("remote", "add", "backup", remote);
  compare(".");
  l.git("fetch", "-q", "backup");
  l.git("branch", "-u", "backup/" + l.git("branch", "--show-current"));
  compare(".");
  l.put("a", "edited\n");
  chmodSync(join(l.src, "b"), 0o755);
  compare(".", "--on", "peer");
  l.put("inner/note", "nested");
  l.git("-C", "inner", "init", "-q");
  l.git("-C", "inner", "add", ".");
  l.git("-C", "inner", "commit", "-qm", "nested");
  compare(".", "--rule", "local local/", "--rule", "hidden hid/", "--rule", "cache cached/");
});

test("named plans report the source directory while measuring checkout edits", t => {
  const l = lab(t, { a: "old" });
  l.ok("new", ".", "--name", "c", "--copy");
  l.edit("a", "changed");
  const plan = JSON.parse(l.ok("--json", "plan", "c"));
  assert.equal(plan.root, l.src);
  assert.deepEqual(plan.source, {files: 1, bytes: 7, paths: ["a"]});
  assert.equal(l.has("a"), "old");
  assert.match(l.run("--json", "plan", "c", "--rule", "hidden a").stderr, /rules are fixed/);
});
