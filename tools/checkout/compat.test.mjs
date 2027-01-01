import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { lab } from "./lab.mjs";

test("snapshot IDs work across commands and keep their history after removal", t => {
  const l = lab(t, { a: "old\n" });
  const call = (...args) => JSON.parse(l.ok(...args, "--json"));
  const opened = call("new", ".", "--name", "c", "--copy");
  assert.match(opened.checkout.base, /^b_[a-f0-9]{12}$/);
  assert.equal(opened.capture.files, 1);
  assert.equal(opened.capture.bytes, 4);
  l.edit("a", "one\n");
  assert.equal(l.ok("snap", "c", "--wait"), "s1");
  assert.equal(call("ls", "c").checkouts[0].dirty, false);
  l.edit("a", "two\n");
  assert.deepEqual(call("diff", "c", "s1"), { from: "s1", changes: [{ path: "a", status: "M" }] });
  const second = call("snap", "c", "-m", "second", "--wait").snapshot;
  assert.equal(second.parent, "s1");
  assert.equal(second.id, "s2");
  assert.match(second.tree, /^[0-9a-f]{40}$/);
  const restored = call("new", "--from", "s1", "--name", "old", "--copy");
  assert.equal(restored.checkout.parent, "s1");
  assert.equal(readFileSync(join(restored.checkout.path, "a"), "utf8"), "one\n");
  const fork = call("fork", "c", "--name", "f", "--at", "s1");
  assert.equal(fork.checkout.parent, "s1");
  assert.equal(readFileSync(join(fork.checkout.path, "a"), "utf8"), "one\n");
  l.ok("rm", "f", "--force");
  l.ok("rm", "old", "--force");
  l.ok("rm", "c");
  assert.deepEqual(call("ls").snapshots.map(s => s.id), ["s1", "s2"]);
  assert.deepEqual(call("drop", "s2"), {});
  assert.deepEqual(call("ls", "c").snapshots.map(s => s.id), ["s1"]);
});

test("apply reports a three-way merge separately from a direct write", t => {
  const l = lab(t, { a: "1\n2\n3\n4\n5\n6\n", b: "before\n" });
  l.ok("new", ".", "--name", "c", "--copy");
  l.edit("a", "mine\n2\n3\n4\n5\n6\n");
  l.edit("b", "after\n");
  l.put("a", "1\n2\n3\n4\n5\nother\n");
  const preview = JSON.parse(l.ok("--json", "apply", "c", "--dry-run"));
  assert.deepEqual(preview.applied, [{path:"b", status:"M"}]);
  assert.deepEqual(preview.merged, ["a"]);
  assert.equal(l.has("b"), "before\n");
  const done = JSON.parse(l.ok("apply", "c", "--json"));
  assert.deepEqual(done.merged, ["a"]);
  assert.equal(l.has("a"), "mine\n2\n3\n4\n5\nother\n");
  assert.equal(l.has("b"), "after\n");
  assert.equal(done.snapshot.label, "apply");
  assert.equal(JSON.parse(l.ok("--json", "ls")).snapshots[0].tree, done.snapshot.tree);
});

test("the two CLIs agree on the Git checkout lifecycle", {skip: !process.env.OVNFS_BIN}, t => {
  const l = lab(t, { a: "one\n", b: "two\n", ".gitignore": "*.log\nout/\n" });
  l.put("out/build", "ignored");
  l.put("demo.log", "example");
  l.put("new", "dirty\n");
  const env = { HOME:l.home, PATH:process.env.PATH, GIT_CONFIG_NOSYSTEM:"1" };
  const ref = (...args) => execFileSync(process.env.OVNFS_BIN, args, {
    cwd:l.src, env, encoding:"utf8", timeout:60000, stdio:["ignore","pipe","pipe"],
  }).trimEnd();
  l.cleanup.push(() => spawnSync(process.env.OVNFS_BIN, ["stop"], {cwd:l.src, env, timeout:20000}));
  const bases = new Map();
  function normalized(text, side) {
    return JSON.parse(text, (key, v) => {
      if (key === "base") {
        assert.match(v, /^b_[a-f0-9]{12}$/);
        if (!bases.has(side)) bases.set(side, v);
        assert.equal(v, bases.get(side));
        return "base";
      }
      if (key === "created" || key === "touched") {
        assert.ok(Number.isFinite(Date.parse(v)));
        return v.startsWith("0001") ? v : "time";
      }
      if (key === "seconds") { assert.ok(v > 0); return "elapsed"; }
      if (key === "path" && v.startsWith(l.root + "/")) return v.split("/").at(-1);
      return v;
    });
  }
  const check = (...args) => {
    const expected = ref("--json", ...args);
    const observed = l.ok("--json", ...args);
    assert.deepEqual(normalized(observed, "blood"), normalized(expected, "ovnfs"), args.join(" "));
  };
  check("new", ".", "--name", "c");
  check("ls");
  const theirs = join(l.home, "checkouts", "c");
  for (const path of [theirs,l.work]) writeFileSync(join(path,"a"), "updated\n");
  check("ls", "c");
  check("diff", "c", "-p");
  assert.equal(l.ok("diff","c","-p"), ref("diff","c","-p"));
  check("snap", "c", "-m", "reviewed", "--wait");
  check("ls", "c");
  check("diff", "c", "s1");
  const initial = l.has("a");
  const expected = ref("--json", "apply", "c");
  assert.equal(l.has("a"), "updated\n");
  l.put("a", initial);
  const actual = l.ok("--json", "apply", "c");
  assert.equal(l.has("a"), "updated\n");
  assert.deepEqual(normalized(actual,"blood"), normalized(expected,"ovnfs"));
  check("diff", "c");
  check("ls");
  check("apply", "c", "--dry-run");
  check("rm", "c");
  check("ls");
  check("drop", "s1");
});

test("non-Git folders have capture totals and no repositories", t => {
  const l = lab(t, { x: "abc" }, false);
  const {checkout, capture} = JSON.parse(l.ok("--json","new",".","--name","c"));
  assert.equal(checkout.git,false);
  assert.equal(capture.repos,null);
  assert.deepEqual([capture.files, capture.bytes, capture.hashed, capture.hashed_bytes], [1,3,1,3]);
});

test("public status exposes the running server and native serve keeps diagnostics", t => {
  const l = lab(t, {a:"old\n"});
  const idle = l.run("--json","status");
  assert.equal(idle.status,1);
  assert.equal(idle.stdout,"");
  assert.match(idle.stderr,/not running/);
  const start = JSON.parse(l.ok("--json","start"));
  assert.equal(start.version,5);
  assert.equal(start.snapshots,0);
  assert.equal(start.mount,l.env.CHECKOUTS_DIR);
  assert.equal(start.state,l.env.CHECKOUTS_STATE);
  assert.equal(start.pid, JSON.parse(l.ok("serve","status","--json")).pid);
  l.ok("new",".","--name","c","--copy");
  l.edit("a","new\n");
  const fork = JSON.parse(l.ok("--json","fork","c","--name","d"));
  assert.equal(fork.snapshot.id,"s1");
  assert.equal(fork.checkout.parent,"s1");
  assert.equal(fork.checkout.dirty,false);
  const s=JSON.parse(l.ok("--json","status"));
  assert.equal(s.checkouts,2);
  assert.equal(s.snapshots,1);
  assert.equal(s.bases,1);
  assert.equal(s.layers,1);
  assert.ok(s.uptime_s >= start.uptime_s);
  assert.equal(typeof s.memory.used,"number");
  assert.equal(typeof s.blob_cache.limit,"number");
  assert.match(l.ok("ls"), /^CHECKOUT\s+SOURCE\s+SNAPS\s+CHANGED\s+TOUCHED\s+PATH/);
  assert.match(l.ok("ls","c"), /^ID\s+LABEL\s+CREATED\s+TREE\ns1\s/);
  assert.deepEqual(JSON.parse(l.ok("--json","stop")), {});
});
