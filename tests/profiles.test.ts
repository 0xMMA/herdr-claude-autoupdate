import assert from "node:assert/strict";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { activeProfiles as resolveProfiles, readAllSessions, type ProfileSetting } from "../src/profiles.ts";
import type { Paths } from "../src/paths.ts";
import { session, tempDir, writeSession } from "./helpers.ts";

/** A home directory with `~/.claude` and `~/.claude-work`, and the paths of a clock without CLAUDE_CONFIG_DIR. */
function home() {
  const root = tempDir();
  const standard = join(root, ".claude");
  const work = join(root, ".claude-work");
  mkdirSync(join(standard, "sessions"), { recursive: true });
  mkdirSync(work);
  return { root, standard, work, paths: { sessionsDir: join(standard, "sessions"), claudeConfigFile: join(root, ".claude.json") } };
}

/** The rules are the same on every platform except Windows, where the setting is ignored. */
const activeProfiles = (paths: Pick<Paths, "sessionsDir" | "claudeConfigFile">, settings: ProfileSetting[]) => resolveProfiles(paths, settings, "linux");

const launchers = (active: ReturnType<typeof activeProfiles>) => active.profiles.map((p) => p.launcher);

test("R18: without the setting there is only the default profile", () => {
  const { paths } = home();
  const active = activeProfiles(paths, []);
  assert.deepEqual(active, {
    profiles: [{ launcher: "claude", sessionsDir: paths.sessionsDir, configFile: paths.claudeConfigFile }],
    warnings: [],
  });
});

test("R18: a session belongs to the profile in whose folder it is found, which has its own .claude.json", () => {
  const { paths, work } = home();
  const active = activeProfiles(paths, [{ launcher: "claude-work", configDir: work }]);
  assert.deepEqual(active.warnings, []);
  writeSession(paths.sessionsDir, session({ pid: 1, sessionId: "mine" }));
  writeSession(join(work, "sessions"), session({ pid: 2, sessionId: "works" }));
  assert.deepEqual(
    readAllSessions(active.profiles).map((s) => [s.sessionId, s.profile.launcher, s.profile.configFile]),
    [
      ["mine", "claude", paths.claudeConfigFile],
      ["works", "claude-work", join(work, ".claude.json")],
    ],
  );
});

test("R18: profiles that share a sessions folder are left alone, because their sessions look the same", () => {
  const { paths, work, standard, root } = home();
  symlinkSync(paths.sessionsDir, join(work, "sessions"), "junction");
  const other = join(root, ".claude-oss");
  mkdirSync(other);
  const active = activeProfiles(paths, [
    { launcher: "claude-work", configDir: work },
    { launcher: "claude-oss", configDir: other },
  ]);
  assert.deepEqual(launchers(active), ["claude-oss"]);
  assert.match(active.warnings.join(), /claude and claude-work share one sessions folder/);

  // With CLAUDE_CONFIG_DIR=~/.claude Claude uses another .claude.json than without it.
  assert.deepEqual(launchers(activeProfiles(paths, [{ launcher: "claude-home", configDir: standard }])), []);
  const twice = [
    { launcher: "a", configDir: other },
    { launcher: "b", configDir: other },
  ];
  mkdirSync(join(other, "sessions"));
  assert.deepEqual(launchers(activeProfiles(paths, twice)), ["claude"], "two launchers for one folder");
});

test("R18: a configured entry replaces the default one that it describes", () => {
  const { work } = home();
  // herdr's server was started with CLAUDE_CONFIG_DIR=~/.claude-work.
  const paths = { sessionsDir: join(work, "sessions"), claudeConfigFile: join(work, ".claude.json") };
  assert.deepEqual(launchers(activeProfiles(paths, [{ launcher: "claude-work", configDir: work }])), ["claude-work"]);

  // The panes' shells export CLAUDE_CONFIG_DIR, herdr's server does not have it.
  const { paths: standard } = home();
  const active = activeProfiles(standard, [{ launcher: "claude", configDir: work }]);
  assert.deepEqual(active.profiles.map((p) => [p.launcher, p.sessionsDir]), [["claude", join(work, "sessions")]]);
});

test("R18: a profile directory that does not exist is reported", () => {
  const { paths, root } = home();
  const active = activeProfiles(paths, [{ launcher: "claude-wrok", configDir: join(root, ".claude-wrok") }]);
  assert.match(active.warnings.join(), /\.claude-wrok \(claude-wrok\) does not exist/);
  assert.deepEqual(launchers(active), ["claude", "claude-wrok"], "it may be created later");
});

test("R18: naming the default profile explicitly changes nothing", () => {
  const { paths, standard, work } = home();
  const active = activeProfiles(paths, [
    { launcher: "claude", configDir: standard },
    { launcher: "claude-work", configDir: work },
  ]);
  assert.deepEqual(active.warnings, []);
  assert.deepEqual(active.profiles[0], { launcher: "claude", sessionsDir: paths.sessionsDir, configFile: paths.claudeConfigFile });
  assert.deepEqual(launchers(active), ["claude", "claude-work"]);
});

test("R18: on Windows the setting is reported and ignored", () => {
  const { paths, work } = home();
  const active = resolveProfiles(paths, [{ launcher: "claude-work", configDir: work }], "win32");
  assert.deepEqual(launchers(active), ["claude"]);
  assert.deepEqual(active.warnings, ["profiles: not supported on Windows yet; ignored"]);
  assert.deepEqual(resolveProfiles(paths, [], "win32").warnings, []);
});
