import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import type { ClaudeSession } from "../src/claude.ts";
import type { Config } from "../src/config.ts";
import type { Assessment } from "../src/gates.ts";
import { HerdrError } from "../src/herdr.ts";
import { agentNameFor, restartPane, sameDraft, type RestartDeps } from "../src/restart.ts";
import { NBSP, FakeHerdr, agent, config, processInfo, profile, screen, session, tempDir } from "./helpers.ts";

const INSTALLED = "2.1.290";
const OLD = session({ pid: 4242, version: "2.1.289", statusUpdatedAt: 0 });
const CLAUDE = { pid: 4242, name: "claude", argv: ["/usr/bin/claude", "--model", "sonnet", "--resume", "stale-id"] };
const SHELL_ONLY = processInfo([{ pid: 100, name: "bash" }]);
const EMPTY = screen({});

function candidate(focused = false): Assessment {
  return { session: OLD, agent: agent({ focused }), outdated: true, verdict: { ok: true } };
}

function setup(over: Partial<Config> = {}) {
  const herdr = new FakeHerdr();
  let now = 1_000_000;
  const logs: string[] = [];
  let sessions: ClaudeSession[] = [OLD];
  herdr.onAgentStart = () => {
    sessions = [session({ pid: 5000, version: INSTALLED })];
  };
  const deps: RestartDeps = {
    herdr,
    config: config(over),
    installed: INSTALLED,
    defaultModeName: "manual",
    pluginId: "claude-autoupdate",
    pluginRoot: "/plugin",
    stateDir: tempDir(),
    readSessions: () => sessions,
    isAlive: () => true,
    dryRunNow: () => false,
    log: (m) => logs.push(m),
    sleep: async (ms) => {
      now += ms;
    },
    now: () => now,
  };
  const setSessions = (next: ClaudeSession[]) => {
    sessions = next;
  };
  return { herdr, deps, logs, setSessions };
}

test("R2/R3: restarts in place with the original flags and the live session id", async () => {
  const { herdr, deps } = setup();
  herdr.agentGets = [agent()];
  herdr.processInfos = [processInfo([CLAUDE]), SHELL_ONLY];
  herdr.screens = [EMPTY];

  const outcome = await restartPane(candidate(), deps);

  assert.deepEqual(outcome, { kind: "restarted", draftRestored: undefined });
  assert.deepEqual(herdr.keys(), [["ctrl+c"], ["ctrl+c"]]);
  const start = herdr.calls.find((c) => c.method === "agentStart")!;
  assert.equal(start.args[1], "w1:p2", "same pane");
  assert.deepEqual(start.args[2], ["--model", "sonnet", "--permission-mode", "auto", "--resume", OLD.sessionId]);
  assert.equal(herdr.count("openPluginPane"), 0, "no popup for an unfocused pane");
});

test("R16: dry run touches nothing", async () => {
  const { herdr, deps } = setup({ dryRun: true });
  herdr.agentGets = [agent({ focused: true })];
  herdr.processInfos = [processInfo([CLAUDE])];
  herdr.screens = [EMPTY];
  const outcome = await restartPane(candidate(true), deps);
  assert.equal(outcome.kind, "dry-run");
  assert.equal(herdr.count("sendKeys"), 0);
  assert.equal(herdr.count("agentStart"), 0);
  assert.equal(herdr.count("openPluginPane"), 0);
});

test("R5: re-checks right before acting", async () => {
  const { herdr, deps } = setup();
  herdr.agentGets = [agent({ agent_status: "working" })];
  assert.deepEqual(await restartPane(candidate(), deps), { kind: "skipped", reason: "herdr: working" });

  herdr.agentGets = [agent()];
  herdr.processInfos = [processInfo([{ pid: 999, name: "node" }])];
  assert.equal((await restartPane(candidate(), deps)).kind, "skipped", "claude no longer in the foreground");

  herdr.processInfos = [processInfo([CLAUDE])];
  herdr.screens = ["no prompt box here"];
  assert.equal((await restartPane(candidate(), deps)).kind, "skipped", "dialog open");
  assert.equal(herdr.count("sendKeys"), 0);
});

test("R7: the focused pane gets a countdown; a key press cancels", async () => {
  const { herdr, deps } = setup();
  herdr.agentGets = [agent({ focused: true })];
  herdr.processInfos = [processInfo([CLAUDE])];
  herdr.screens = [EMPTY];
  herdr.onOpenPane = (env) => writeFileSync(env.CAU_RESULT!, "cancel");
  assert.deepEqual(await restartPane(candidate(true), deps), { kind: "declined" });
  assert.equal(herdr.count("sendKeys"), 0);
});

test("R7: when the countdown runs out, the focused pane is restarted", async () => {
  const { herdr, deps } = setup();
  herdr.agentGets = [agent({ focused: true })];
  herdr.processInfos = [processInfo([CLAUDE]), processInfo([CLAUDE]), SHELL_ONLY];
  herdr.screens = [EMPTY];
  herdr.onOpenPane = (env) => writeFileSync(env.CAU_RESULT!, "proceed");
  assert.equal((await restartPane(candidate(true), deps)).kind, "restarted");
  const open = herdr.calls.find((c) => c.method === "openPluginPane")!;
  assert.equal(open.args[1], "countdown");
  assert.equal((open.args[3] as Record<string, string>).CAU_SECONDS, "5");
});

test("R7: without a popup the focused pane waits unless it has been idle for long", async () => {
  const { herdr, deps } = setup({ focusedUnattendedMinutes: 30 });
  herdr.agentGets = [agent({ focused: true })];
  herdr.processInfos = [processInfo([CLAUDE]), SHELL_ONLY];
  herdr.screens = [EMPTY];
  herdr.openPaneError = new HerdrError("ui_busy", "modal open");
  const recent = { ...candidate(true), session: { ...OLD, statusUpdatedAt: deps.now() - 60_000 } };
  assert.equal((await restartPane(recent, deps)).kind, "skipped");
  herdr.processInfos = [processInfo([CLAUDE]), processInfo([CLAUDE]), SHELL_ONLY];
  const longIdle = { ...candidate(true), session: { ...OLD, statusUpdatedAt: deps.now() - 3_600_000 } };
  assert.equal((await restartPane(longIdle, deps)).kind, "restarted");
});

test("R6: an unsent draft goes through the input history and comes back", async () => {
  const { herdr, deps } = setup();
  const draft = screen({ promptLines: [`❯${NBSP}write the changelog`] });
  herdr.agentGets = [agent()];
  herdr.processInfos = [processInfo([CLAUDE]), SHELL_ONLY];
  // before, after Esc Esc, new session ready, after Up
  herdr.screens = [draft, EMPTY, EMPTY, draft];
  const outcome = await restartPane(candidate(), deps);
  assert.deepEqual(outcome, { kind: "restarted", draftRestored: true });
  assert.deepEqual(herdr.keys(), [["esc", "esc"], ["ctrl+c"], ["ctrl+c"], ["up"]]);
});

test("R6: if Up recalls something else, step back and report it", async () => {
  const { herdr, deps, logs } = setup();
  herdr.agentGets = [agent()];
  herdr.processInfos = [processInfo([CLAUDE]), SHELL_ONLY];
  herdr.screens = [
    screen({ promptLines: [`❯${NBSP}my draft`] }),
    EMPTY,
    EMPTY,
    screen({ promptLines: [`❯${NBSP}an older prompt`] }),
  ];
  const outcome = await restartPane(candidate(), deps);
  assert.deepEqual(outcome, { kind: "restarted", draftRestored: false });
  assert.deepEqual(herdr.keys().at(-1), ["down"]);
  assert.ok(logs.some((l) => l.includes("my draft")), "the draft text is kept in the log");
});

test("R6/R16: if the draft cannot be parked, nothing is restarted", async () => {
  const { herdr, deps } = setup();
  const draft = screen({ promptLines: [`❯${NBSP}keep me`] });
  herdr.agentGets = [agent()];
  herdr.processInfos = [processInfo([CLAUDE])];
  herdr.screens = [draft, draft];
  const outcome = await restartPane(candidate(), deps);
  assert.equal(outcome.kind, "failed");
  assert.equal(herdr.count("agentStart"), 0);
  assert.ok(!herdr.keys().some((k) => k.includes("ctrl+c")));
});

test("R16: a Claude that does not exit is left running, never killed", async () => {
  const { herdr, deps } = setup();
  herdr.agentGets = [agent()];
  herdr.processInfos = [processInfo([CLAUDE])];
  herdr.screens = [EMPTY];
  const outcome = await restartPane(candidate(), deps);
  assert.deepEqual(outcome, { kind: "failed", reason: "claude did not exit after Ctrl+C" });
  assert.equal(herdr.count("agentStart"), 0);
});

test("agent_not_ready from agent start still counts as started", async () => {
  const { herdr, deps } = setup();
  herdr.agentGets = [agent()];
  herdr.processInfos = [processInfo([CLAUDE]), SHELL_ONLY];
  herdr.screens = [EMPTY];
  herdr.startError = new HerdrError("agent_not_ready", "blocked at startup");
  assert.equal((await restartPane(candidate(), deps)).kind, "restarted");
  assert.equal(herdr.count("agentStart"), 1);
});

test("R16: a resume that does not come up on the new version is reported as failed", async () => {
  const { herdr, deps } = setup();
  herdr.onAgentStart = undefined; // session files never change
  herdr.agentGets = [agent()];
  herdr.processInfos = [processInfo([CLAUDE]), SHELL_ONLY];
  herdr.screens = [EMPTY];
  assert.equal((await restartPane(candidate(), deps)).kind, "failed");
});

test("reuses the agent's herdr name, or derives a valid one", async () => {
  assert.equal(agentNameFor("wA:p3"), "cau-wa-p3");
  assert.match(agentNameFor("w12345678901234567890:p12345678901"), /^[a-z][a-z0-9_-]{0,31}$/);

  const { herdr, deps } = setup();
  herdr.agentGets = [agent({ name: "reviewer" })];
  herdr.processInfos = [processInfo([CLAUDE]), SHELL_ONLY];
  herdr.screens = [EMPTY];
  await restartPane(candidate(), deps);
  assert.equal(herdr.calls.find((c) => c.method === "agentStart")!.args[0], "reviewer");
});

test("R1: waits for herdr to release the pane when it still lists the old agent", async () => {
  const { herdr, deps, logs } = setup();
  herdr.agentGets = [agent({ name: "cau-w1-p2" })];
  herdr.processInfos = [processInfo([CLAUDE]), SHELL_ONLY];
  herdr.screens = [EMPTY];
  herdr.startRejections = [
    new HerdrError("agent_name_taken", "agent name cau-w1-p2 is already used"),
    new HerdrError("agent_name_taken", "agent name cau-w1-p2 is already used"),
    new HerdrError("agent_pane_busy", "agent target pane w1:p2 is not an available shell"),
  ];

  assert.deepEqual(await restartPane(candidate(), deps), { kind: "restarted", draftRestored: undefined });
  const starts = herdr.calls.filter((c) => c.method === "agentStart");
  assert.equal(starts.length, 4);
  assert.deepEqual(starts[3], starts[0], "same name, pane and arguments on every try");
  assert.equal(logs.filter((l) => l.includes("has not released the pane yet")).length, 1, "logged once");
});

test("R16: a pane that herdr does not release in time is reported as failed", async () => {
  const { herdr, deps } = setup();
  herdr.agentGets = [agent()];
  herdr.processInfos = [processInfo([CLAUDE]), SHELL_ONLY];
  herdr.screens = [EMPTY];
  herdr.startError = new HerdrError("agent_name_taken", "agent name cau-w1-p2 is already used");
  const before = deps.now();
  assert.deepEqual(await restartPane(candidate(), deps), {
    kind: "failed",
    reason: "agent start failed: agent name cau-w1-p2 is already used",
  });
  assert.ok(deps.now() - before >= 10_000, "outlasts herdr's slowest process re-check (5 s)");
  assert.ok(deps.now() - before <= 30_000, "gives up eventually");
});

test("R16: does not start Claude in a pane the user has started using meanwhile", async () => {
  const { herdr, deps } = setup();
  const shell = { pid: 100, name: "bash" }; // the pane's shell_pid
  herdr.agentGets = [agent()];
  herdr.processInfos = [processInfo([CLAUDE]), processInfo([shell]), processInfo([shell]), processInfo([{ pid: 6000, name: "vim" }])];
  herdr.screens = [EMPTY];
  herdr.startError = new HerdrError("agent_pane_busy", "agent target pane w1:p2 is not an available shell");
  assert.deepEqual(await restartPane(candidate(), deps), {
    kind: "failed",
    reason: "agent start failed: vim was started in the pane meanwhile",
  });
  assert.equal(herdr.count("agentStart"), 2, "retried with only the shell in the pane, not with vim");
});

test("R1: a session the user resumed by hand meanwhile counts as restarted", async () => {
  const { herdr, deps, setSessions } = setup();
  herdr.onAgentStart = () => setSessions([session({ pid: 6000, version: INSTALLED })]);
  herdr.agentGets = [agent()];
  herdr.processInfos = [processInfo([CLAUDE]), SHELL_ONLY, processInfo([{ pid: 6000, name: "claude" }])];
  herdr.screens = [EMPTY];
  herdr.startError = new HerdrError("agent_pane_busy", "agent target pane w1:p2 is not an available shell");
  assert.deepEqual(await restartPane(candidate(), deps), { kind: "restarted", draftRestored: undefined });
  assert.equal(herdr.count("agentStart"), 1);
});

test("R16: a start that herdr may have typed into the pane is never repeated", async () => {
  const { herdr, deps } = setup();
  herdr.onAgentStart = undefined;
  herdr.agentGets = [agent()];
  herdr.screens = [EMPTY];
  for (const code of ["timeout", "herdr_failed", "agent_start_failed", "agent_start_input_failed", "agent_name_not_found"]) {
    herdr.calls = [];
    herdr.processInfos = [processInfo([CLAUDE]), SHELL_ONLY];
    herdr.startError = new HerdrError(code, code);
    assert.deepEqual(await restartPane(candidate(), deps), { kind: "failed", reason: `agent start failed: ${code}` });
    assert.equal(herdr.count("agentStart"), 1, code);
  }
});

test("sameDraft ignores re-wrapping", () => {
  assert.equal(sameDraft("a long\nline", "a long line"), true);
  assert.equal(sameDraft("", ""), false);
  assert.equal(sameDraft("a", "b"), false);
});

test("R7: a popup that was shown but never answered blocks the restart", async () => {
  const { herdr, deps } = setup({ focusedUnattendedMinutes: 0 });
  herdr.agentGets = [agent({ focused: true })];
  herdr.processInfos = [processInfo([CLAUDE])];
  herdr.screens = [EMPTY];
  herdr.onOpenPane = () => {}; // opened, but the answer file never appears
  assert.deepEqual(await restartPane(candidate(true), deps), { kind: "skipped", reason: "the countdown popup did not answer" });
  assert.equal(herdr.count("sendKeys"), 0);
});

test("R5: after the countdown the session file is checked again", async () => {
  const { herdr, deps, setSessions } = setup();
  herdr.agentGets = [agent({ focused: true })];
  herdr.processInfos = [processInfo([CLAUDE])];
  herdr.screens = [EMPTY];
  herdr.onOpenPane = (env) => {
    setSessions([{ ...OLD, status: "busy" }]); // the user sent a prompt meanwhile
    writeFileSync(env.CAU_RESULT!, "proceed");
  };
  assert.deepEqual(await restartPane(candidate(true), deps), { kind: "skipped", reason: "claude is busy" });
  assert.equal(herdr.count("sendKeys"), 0);
});

test("R16: a herdr failure after the first key still ends in a recorded failure", async () => {
  const { herdr, deps } = setup();
  herdr.agentGets = [agent()];
  herdr.processInfos = [processInfo([CLAUDE])];
  herdr.screens = [EMPTY];
  herdr.sendKeysError = new HerdrError("timeout", "herdr command timed out");
  const outcome = await restartPane(candidate(), deps);
  assert.equal(outcome.kind, "failed");
  assert.match((outcome as { reason: string }).reason, /interrupted: herdr command timed out/);
});

test("R6: the draft comes back even when the version check fails afterwards", async () => {
  const { herdr, deps, setSessions } = setup();
  herdr.onAgentStart = () => setSessions([session({ pid: 5000, version: "2.1.289" })]);
  const draft = screen({ promptLines: [`❯${NBSP}keep this`] });
  herdr.agentGets = [agent()];
  herdr.processInfos = [processInfo([CLAUDE]), SHELL_ONLY];
  herdr.screens = [draft, EMPTY, EMPTY, draft];
  const outcome = await restartPane(candidate(), deps);
  assert.deepEqual(outcome, { kind: "failed", reason: "resumed, but still on 2.1.289" });
  assert.deepEqual(herdr.keys().at(-1), ["up"], "draft recalled before reporting the failure");
});

test("R3/R16: no mode in the footer resumes in the default mode, not the settings default", async () => {
  const { herdr, deps } = setup();
  herdr.agentGets = [agent()];
  herdr.processInfos = [processInfo([CLAUDE]), SHELL_ONLY];
  herdr.screens = [screen({ footer: "  ? for shortcuts" })];
  await restartPane(candidate(), deps);
  const args = herdr.calls.find((c) => c.method === "agentStart")!.args[2] as string[];
  assert.deepEqual(args, ["--model", "sonnet", "--permission-mode", "manual", "--resume", OLD.sessionId]);
});

test("R3: a session started with --worktree is not touched", async () => {
  const { herdr, deps } = setup();
  herdr.agentGets = [agent()];
  herdr.processInfos = [processInfo([{ ...CLAUDE, argv: ["claude", "-w", "feature"] }])];
  herdr.screens = [EMPTY];
  const outcome = await restartPane(candidate(), deps);
  assert.equal(outcome.kind, "unsupported");
  assert.equal(herdr.count("sendKeys"), 0);
});

test("R3/R16: without the default mode's name, a pane in default mode waits", async () => {
  const { herdr, deps } = setup();
  deps.defaultModeName = undefined;
  herdr.agentGets = [agent()];
  herdr.processInfos = [processInfo([CLAUDE])];
  herdr.screens = [screen({ footer: "  ? for shortcuts" })];
  assert.deepEqual(await restartPane(candidate(), deps), { kind: "skipped", reason: "the default permission mode name is not known yet" });
  assert.equal(herdr.count("sendKeys"), 0);
});

test("R16: a leftover session file of an earlier process is not taken for the resumed one", async () => {
  const { herdr, deps, setSessions } = setup();
  const stale = session({ pid: 777, version: INSTALLED }); // same session id, crashed earlier
  setSessions([OLD, stale]);
  herdr.onAgentStart = () => setSessions([stale]); // the resume never comes up
  herdr.agentGets = [agent()];
  herdr.processInfos = [processInfo([CLAUDE]), SHELL_ONLY];
  herdr.screens = [EMPTY];
  assert.deepEqual(await restartPane(candidate(), deps), { kind: "failed", reason: "the resumed session did not come up" });
});

test("R6: a herdr error while recalling the draft does not turn a restart into a failure", async () => {
  const { herdr, deps, setSessions } = setup();
  herdr.onAgentStart = () => {
    setSessions([session({ pid: 5000, version: INSTALLED })]);
    herdr.sendKeysError = new HerdrError("timeout", "herdr command timed out");
  };
  herdr.agentGets = [agent()];
  herdr.processInfos = [processInfo([CLAUDE]), SHELL_ONLY];
  herdr.screens = [screen({ promptLines: [`❯${NBSP}my draft`] }), EMPTY, EMPTY];
  assert.deepEqual(await restartPane(candidate(), deps), { kind: "restarted", draftRestored: false });
});

test("R16: a retry sends Ctrl+C as a pair again", async () => {
  const { herdr, deps } = setup();
  herdr.agentGets = [agent()];
  herdr.processInfos = [processInfo([CLAUDE])];
  herdr.screens = [EMPTY];
  await restartPane(candidate(), deps);
  assert.deepEqual(herdr.keys(), [["ctrl+c"], ["ctrl+c"], ["ctrl+c"], ["ctrl+c"]]);
});

test("R16: switching to dry run stops a restart that is about to start", async () => {
  const { herdr, deps } = setup();
  deps.dryRunNow = () => true; // the user ran the dry-run action a moment ago
  herdr.agentGets = [agent()];
  herdr.processInfos = [processInfo([CLAUDE])];
  herdr.screens = [EMPTY];
  assert.equal((await restartPane(candidate(), deps)).kind, "dry-run");
  assert.equal(herdr.count("sendKeys"), 0);
});

const WORK = profile("claude-work", "/home/u/.claude-work");

function setupWork(argv: string[] = ["claude", "--model", "sonnet"], over: Partial<Config> = {}) {
  const s = setup(over);
  const old = { ...OLD, profile: WORK };
  s.setSessions([old]);
  s.herdr.onAgentStart = () => s.setSessions([session({ pid: 5000, version: INSTALLED, profile: WORK })]);
  s.herdr.agentGets = [agent()];
  s.herdr.processInfos = [processInfo([{ ...CLAUDE, argv }]), SHELL_ONLY];
  s.herdr.screens = [EMPTY];
  return { ...s, work: { ...candidate(), session: old } };
}
const typed = (herdr: FakeHerdr) => herdr.calls.filter((c) => c.method === "runInPane").map((c) => c.args);

test("R18: a profile's session is resumed with the profile's launcher", async () => {
  const { herdr, deps, work } = setupWork(["claude", "--add-dir", "/srv/my dir"]);
  assert.deepEqual(await restartPane(work, deps), { kind: "restarted", draftRestored: undefined });
  assert.deepEqual(typed(herdr), [["w1:p2", `claude-work --add-dir '/srv/my dir' --permission-mode auto --resume ${OLD.sessionId}`]]);
  assert.equal(herdr.count("agentStart"), 0, "herdr would start plain claude, in the default profile");
  assert.equal(herdr.count("agentRename"), 0, "an unnamed pane stays unnamed");
});

test("R18: nothing is typed while anything but the shell runs in the pane", async () => {
  // A wrapper script outlives Claude for a moment.
  const wrapper = processInfo([{ pid: 300, name: "bash" }]);
  const slow = setupWork();
  slow.herdr.processInfos = [processInfo([CLAUDE]), wrapper, wrapper, wrapper, processInfo([{ pid: 100, name: "bash" }])];
  assert.equal((await restartPane(slow.work, slow.deps)).kind, "restarted");
  assert.equal(typed(slow.herdr).length, 1);

  // herdr leaves out what it may not inspect, e.g. sudo on macOS.
  const hidden = setupWork();
  hidden.herdr.processInfos = [processInfo([CLAUDE]), processInfo([])];
  assert.deepEqual(await restartPane(hidden.work, hidden.deps), {
    kind: "failed",
    reason: "an unknown program is still running in the pane, so claude-work was not typed",
    launcherFailed: true,
  });
  assert.equal(typed(hidden.herdr).length, 0);

  const busy = setupWork();
  busy.herdr.processInfos = [processInfo([CLAUDE]), processInfo([{ pid: 300, name: "vim" }])];
  const outcome = await restartPane(busy.work, busy.deps);
  assert.deepEqual(outcome, { kind: "failed", reason: "vim is still running in the pane, so claude-work was not typed", launcherFailed: true });
  assert.equal(typed(busy.herdr).length, 0);
});

test("R18: if the user resumes the session by hand first, nothing is typed", async () => {
  const { herdr, deps, work, setSessions } = setupWork();
  herdr.processInfos = [processInfo([CLAUDE]), SHELL_ONLY, processInfo([{ pid: 5000, name: "claude" }])];
  const readSessions = deps.readSessions;
  deps.readSessions = () => {
    if (herdr.count("processInfo") >= 3) setSessions([session({ pid: 5000, version: INSTALLED, profile: WORK })]);
    return readSessions();
  };
  assert.equal((await restartPane(work, deps)).kind, "restarted");
  assert.equal(typed(herdr).length, 0);
});

test("R18: a session that comes back under another profile is reported", async () => {
  const { herdr, deps, work, setSessions } = setupWork();
  herdr.onAgentStart = () => setSessions([session({ pid: 5000, version: INSTALLED })]);
  const outcome = await restartPane(work, deps);
  assert.deepEqual(outcome, {
    kind: "failed",
    reason: "came back under claude instead of claude-work; exit it and resume it yourself",
    launcherFailed: true,
  });
});

test("R18: the pane keeps its agent name", async () => {
  const { herdr, deps, work, logs } = setupWork();
  herdr.agentGets = [agent({ name: "reviewer" })];
  herdr.renameRejections = [new HerdrError("agent_not_found", "not detected yet")];
  assert.equal((await restartPane(work, deps)).kind, "restarted");
  assert.deepEqual(herdr.calls.filter((c) => c.method === "agentRename").map((c) => c.args), [["w1:p2", "reviewer"], ["w1:p2", "reviewer"]]);

  const lost = setupWork();
  lost.herdr.agentGets = [agent({ name: "reviewer" })];
  lost.herdr.renameRejections = Array.from({ length: 100 }, () => new HerdrError("agent_name_taken", "taken"));
  assert.equal((await restartPane(lost.work, lost.deps)).kind, "restarted", "the restart itself worked");
  assert.match(lost.logs.join("\n"), /could not give the pane its agent name reviewer back \(taken\)/);
  assert.equal(logs.join("\n").includes("agent name"), false);
});

test("R3/R18: bypass mode that was switched off is not switched on again by the launcher", async () => {
  // e.g. alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work claude --dangerously-skip-permissions'
  const { herdr, deps, work } = setupWork(["claude", "--dangerously-skip-permissions"]);
  const outcome = await restartPane(work, deps); // the footer shows auto mode
  assert.equal(outcome.kind, "unsupported");
  assert.match((outcome as { reason: string }).reason, /bypass mode is off now, but claude-work could switch it on again/);
  assert.equal(herdr.count("sendKeys"), 0);

  const still = setupWork(["claude", "--dangerously-skip-permissions"]);
  still.herdr.screens = [screen({ footer: "  ⏵⏵ bypass permissions on (shift+tab to cycle)" })];
  assert.equal((await restartPane(still.work, still.deps)).kind, "restarted");
});

test("R16/R18: arguments that cannot be typed safely are refused before the first key", async () => {
  for (const over of [{}, { dryRun: true }]) {
    const { herdr, deps, work } = setupWork(["claude", "--append-system-prompt", "two\nlines"], over);
    assert.equal((await restartPane(work, deps)).kind, "unsupported");
    assert.equal(herdr.count("sendKeys") + typed(herdr).length, 0);
  }
});

test("R18: a dialog after a typed start is named as the reason", async () => {
  const { herdr, deps, work } = setupWork();
  herdr.onAgentStart = () => {
    herdr.agentGets = [agent({ agent_status: "blocked" })];
  };
  const outcome = await restartPane(work, deps);
  assert.deepEqual(outcome, { kind: "failed", reason: "claude started but waits for input in a dialog; answer it in the pane" });
});

test("R18: unknown launch arguments are not taken for none", async () => {
  // herdr reports no argv for agents under WSL.
  const { herdr, deps, work } = setupWork();
  herdr.processInfos = [{ ...processInfo([]), foreground_processes: [{ pid: CLAUDE.pid, name: "claude", argv: null }] }];
  const outcome = await restartPane(work, deps);
  assert.deepEqual(outcome, { kind: "unsupported", reason: "herdr does not know its launch arguments; restart it yourself with claude-work" });
  assert.equal(herdr.count("sendKeys"), 0);
});

test("R18: a launcher that does not bring the session back is named", async () => {
  const { herdr, deps, work } = setupWork();
  herdr.onAgentStart = undefined; // e.g. "claude-work: command not found"
  assert.deepEqual(await restartPane(work, deps), { kind: "failed", reason: "claude-work did not bring the session back", launcherFailed: true });
});

test("R18: a launcher that goes on after Claude has exited is named", async () => {
  // A wrapper script runs beside Claude from the start; what a shell function calls next does not.
  const wrapper = { pid: 300, name: "bash" };
  const next = { pid: 301, name: "rsync" };
  for (const [before, after] of [[[wrapper, CLAUDE], [next, wrapper]], [[CLAUDE], [next]]]) {
    const { herdr, deps, work } = setupWork();
    herdr.processInfos = [processInfo(before!), processInfo(after!)];
    const outcome = await restartPane(work, deps);
    assert.deepEqual(outcome, { kind: "failed", reason: "rsync is still running in the pane, so claude-work was not typed", launcherFailed: true });
    assert.equal(typed(herdr).length, 0);
  }
});

test("R18: the launcher is not blamed when it was never typed", async () => {
  // The user starts another Claude session in the pane before the plugin can type.
  const { herdr, deps, work } = setupWork();
  herdr.processInfos = [processInfo([CLAUDE]), SHELL_ONLY, processInfo([{ pid: 6000, name: "claude" }])];
  assert.deepEqual(await restartPane(work, deps), { kind: "failed", reason: "the resumed session did not come up" });
  assert.equal(typed(herdr).length, 0);
});

test("R18: a default session that lands in a profile is reported as the launcher's fault", async () => {
  // The shell exports CLAUDE_CONFIG_DIR, but config.json has no entry for plain claude.
  const { herdr, deps, work } = setupWork();
  const standard = { ...work, session: { ...work.session, profile: profile("claude", "/home/u/.claude") } };
  let sessions = [standard.session];
  herdr.onAgentStart = () => (sessions = [{ ...work.session, pid: 6000, version: "2.1.290" }]);
  const outcome = await restartPane(standard, { ...deps, readSessions: () => sessions });
  assert.deepEqual(outcome, { kind: "failed", reason: "came back under claude-work instead of claude; exit it and resume it yourself", launcherFailed: true });
});
