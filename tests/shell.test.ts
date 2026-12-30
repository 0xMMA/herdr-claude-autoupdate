import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { shellLine } from "../src/shell.ts";

test("R18: plain arguments are typed as they are, everything else in single quotes", () => {
  assert.equal(
    shellLine(["claude-work", "--model", "opus", "--effort=high", "--add-dir", "/srv/app", "--resume", "id-1"]),
    "claude-work --model opus --effort=high --add-dir /srv/app --resume id-1",
  );
  assert.equal(shellLine(["c", "--add-dir", "/srv/my dir", "$(x); y", "~", "=ls", ""]), "c --add-dir '/srv/my dir' '$(x); y' '~' '=ls' ''");
  assert.equal(shellLine(["c", "--settings", '{"a":"b"}']), `c --settings '{"a":"b"}'`);
});

test("R18: an argument that shells read differently is refused", () => {
  for (const arg of ["it's", "two\nlines", "tab\there", "esc\u001b[A", "a\\\\b", "ends with \\", "don\u2019t; ls"]) {
    assert.equal(shellLine(["c", arg]), undefined, JSON.stringify(arg));
  }
  assert.equal(shellLine(["c", "a\\b"]), "c 'a\\b'");
});

test("R18: a POSIX shell gives back exactly the arguments that were typed", { skip: process.platform === "win32" && "profiles are not supported on Windows" }, () => {
  const args = ["--x", "--x=y", "/a b", "$HOME `id` $(id)", '{"a": "b\\n"}', "*", "~", "!!", "#x", "a\\b", "", "é ✓", "--append=a b;c|d&e"];
  const line = shellLine(["printf", "%s\\0", ...args])!;
  assert.deepEqual(execFileSync("sh", ["-c", line], { encoding: "utf8" }).split("\0").slice(0, -1), args);
});
