import assert from "node:assert/strict";
import { test } from "node:test";
import { lab } from "./lab.mjs";

test("single-file apply compares raw bytes and checks out a literal path", (t) => {
  const path = "-[a]*.txt";
  const l = lab(t, { [path]: "original\n", "unrelated": "leave alone\n" });
  l.ok("new", ".", "--name", "c", "--copy");
  l.edit(path, "replacement\n");
  assert.match(l.ok("diff", "c", "-p"), /replacement/);
  assert.equal(l.has(path), "original\n");
  l.ok("apply", "c");
  assert.equal(l.has(path), "replacement\n");
  assert.equal(l.has("unrelated"), "leave alone\n");
  assert.equal(l.git("show", "HEAD:" + path), "original");
});
