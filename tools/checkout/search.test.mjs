import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { lab } from "./lab.mjs";

function sample(t) {
  const l = lab(t, {
    a: "00000000000000000fun(123) hello end\n[a\nabc (xyz\nfoo hello\nhello\nparty ٢٣\nabc )\n",
    b: "hello\n",
    "d/a.md": "end   \n",
  });
  symlinkSync("a", join(l.src, "ln"));
  return l;
}

test("grep returns ovnfs context, limits and byte windows with character columns", t => {
  const l = sample(t);
  const grep = (...args) => JSON.parse(l.ok("--json", "grep", ...args));
  assert.deepEqual(grep("hel+o", "--max-columns", "10", "--max-count", "1"), {
    matches: [{path:"a", line:1, text:"...hell...", truncated:true, column:27, count:0}],
    total_matches:2, files_with_matches:1, files_searched:1, limit_reached:true, skipped_oversized:0,
  });
  const contextual = grep("hello", "-C", "1").matches;
  assert.equal(contextual[1].after, undefined);
  assert.equal(contextual[2].before, undefined);
  assert.deepEqual(contextual[2].after, [{line:6,text:"party ٢٣"}]);
  assert.deepEqual(grep("hello", "--multiline").matches.map(m => m.text),
    ["00000000000000000fun(123) hello end", "foo hello\nhello", "hello"]);
  assert.deepEqual(grep("hello", "--max-file-size", "19").matches.map(m => m.path), ["b"]);
  assert.deepEqual(grep("\\d+").matches.map(m => m.line), [1,6]);
  assert.equal(grep("fun(\\d+").total_matches, 1);
  assert.equal(grep("[a").total_matches, 1);
  l.put("utf8", "ééééééééééabcde1234\n");
  const match = grep("abcde","--max-columns","11").matches[0];
  assert.equal(match.column, 11);
  assert.equal(match.text, "...abcde...");
});

test("what grep finds does not depend on the caller's locale", t => {
  const l = sample(t);
  const found = [undefined, "C", "en_US.UTF-8"].map(locale => {
    for (const name of ["LANG", "LC_CTYPE", "LC_ALL"]) delete l.env[name];
    if (locale) l.env.LC_ALL = locale;
    return JSON.parse(l.ok("--json", "grep", "\\d+")).matches.map(m => [m.line, m.column]);
  });
  assert.deepEqual(found[0].map(m => m[0]), [1,6]);
  assert.deepEqual(found[1], found[0]);
  assert.deepEqual(found[2], found[0]);
});

test("glob reports entry kinds, limits and optional metadata without changing native JSON", t => {
  const l = sample(t);
  const glob = (...args) => JSON.parse(l.ok("--json", "glob", "*", ...args));
  assert.deepEqual(glob("--type","dir"), {
    matches:[{path:"d",type:"dir",size:-1,mtime:0}], total:1, truncated:false,
  });
  assert.equal(glob("--limit","2").truncated, true);
  assert.equal(glob("--type","file").total, 4);
  assert.equal(glob("--mtime").matches.find(m => m.path === "b").size, 6);
  l.env.CHECKOUTS_JSON = "native";
  assert.deepEqual(glob(), { paths:["a","b","d/","d/a.md","ln"] });
  assert.deepEqual(JSON.parse(l.ok("--json","grep","end","--glob","*.md")), {
    matches:[{path:"d/a.md",line:1,text:"end   "}],
  });
});

test("live ovnfs and checkout report identical grep and glob JSON", { skip: !process.env.OVNFS_BIN }, t => {
  const l = sample(t);
  const opts = {
    cwd:l.src, env:{ HOME:l.home, PATH:process.env.PATH, GIT_CONFIG_NOSYSTEM:"1" },
    encoding:"utf8", timeout:30000, stdio:["ignore","pipe","pipe"],
  };
  l.cleanup.push(() => spawnSync(process.env.OVNFS_BIN, ["stop"], opts));
  const compare = (...args) => {
    const expected = execFileSync(process.env.OVNFS_BIN, ["--json", ...args], opts);
    assert.deepEqual(JSON.parse(l.ok("--json", ...args)), JSON.parse(expected), args.join(" "));
  };
  for (const args of [
    ["fun(\\d+"], ["[a"], ["(xyz","--multiline"], ["\\d+"], ["hello","--multiline"], ["end"],
    ["hello","-C","1"], ["hello","--mode","count"], ["hello","--mode","filesWithMatches"],
    ["hello","--max-count","1"], ["hello","--offset","1","--max-count","2"], ["hello","--max-count-per-file","1"],
    ["hello","--max-file-size","19"], ["hello","--max-file-size","31"], ["hel+o","--max-columns","10"],
    ["hello","--max-columns","10","-F"], ["missing"], ["hello","--glob","*.md"],
  ]) compare("grep", ...args);
  for (const args of [[],["--limit","2"],["--type","file"],["--type","dir"],["--mtime"]]) {
    compare("glob", "*", ...args);
  }
});
