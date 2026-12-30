# Design

How the plugin meets the [requirements](requirements.md), and which alternatives were rejected.

## Overview

```
 herdr server (one per machine; each runs its own copy of the plugin)
 ┌────────────────────────────────────────────────────────────────────────┐
 │ [[startup]] ─▶ starts the "clock" (once, detached)                     │
 │                                                                        │
 │  clock ─ sleeps 60 s ─▶ stat(claude launcher) ─ unchanged ─┐           │
 │    ▲                         │ changed                     │           │
 │    └─────────────────────────┼─────────────────────────────┘           │
 │                              ▼                                         │
 │           installed version ◀─ symlink target (Linux/macOS)            │
 │                              │  or `claude --version` (Windows)        │
 │                              ▼                                         │
 │           ~/.claude/sessions/*.json: anything older? ── no ──▶ idle    │
 │                              ▼ yes                                     │
 │           herdr CLI, only for those: agent list · process-info ·       │
 │           pane read · send-keys · agent start                          │
 │                                                                        │
 │  Pane w1:p2:  shell ─▶ claude 2.1.289  ══ restart ══▶ claude 2.1.290   │
 │  Pane w1:p3:  shell ─▶ npm run dev     (not Claude → never touched)    │
 └────────────────────────────────────────────────────────────────────────┘
        ▲ Claude Code's own auto-updater installs the new version
```

## The clock

The plugin has exactly one long-running process per herdr server (R11). It is started by
the `[[startup]]` hook (or the `ensure-clock` action), detaches itself, and changes its
working directory away from the plugin directory so it does not lock it on Windows.

It has two modes:

| | idle mode | update mode |
|---|---|---|
| when | almost always | after the launcher changed, on start, after `config.json` changed, on `tick` |
| each interval | `stat()` of the launcher and of `config.json` | read session files; herdr calls for outdated sessions only |
| ends | when the launcher changes | when no outdated session in a herdr pane can still be restarted |

Even in update mode herdr is only asked when at least one outdated session passes the
cheap file checks (idle and quiet long enough). After ten checks without a restart, the
interval grows fivefold until something happens. Session files of processes that no
longer exist are ignored, and duplicate files for one session id are collapsed.

**Finding `claude`.** herdr's server usually does not run with a login shell's `PATH`
(on Linux `~/.local/bin` is often missing), while the panes do. The clock therefore
searches `PATH`, then the standard install locations (`~/.local/bin`, `/opt/homebrew/bin`,
`/usr/local/bin`, `/usr/bin`), unless `claude_path` is set.

**Switching dry run.** The `live` and `dry-run` actions rewrite only `dry_run` in
`config.json` (other settings are kept, an unparsable file is left alone), make sure the
clock runs and send it a `tick`. Right before its first key, a restart reads `config.json`
again, so switching to dry run also stops a restart that is about to happen.

**Single instance and control.** The clock listens on a local socket (a named pipe on
Windows), keyed by the herdr server's socket path. The operating system releases it when
the process dies, so it works as a lock without heartbeats, and the `tick`, `status` and
`stop` actions talk to the clock through it instead of through polled files.

**State.** Everything is read live (R12): herdr's agent list, Claude's session files
(`version`, `status`, `statusUpdatedAt`), the process list of a pane and its screen. The
only stored state is `marks.json`, which records per session the version a restart was
attempted for and its result (`done`, `failed`, `declined`, `dry-run`). In memory the
clock also keeps, per session, a short back-off after a pane was skipped right before
acting, so that one pane cannot block the others.

## Deciding and restarting

```
 cheap (files only):
 marks.json already says done/failed/declined for this version? ── yes ──▶ skip
        │ no
 session file: status "idle" AND idle for ≥ quiet_seconds? ── no ──▶ next check
        │ yes
 herdr:
 pane found for this session AND herdr says idle/done? ── no ──▶ next check
        │ yes
 prompt box visible (no dialog)? ── no ──▶ next check
        │ yes
 pane focused? ── yes ──▶ popup: "Restarting in 5 s · any key cancels"
        │ no              │ cancelled ─▶ declined (until the next version)
        │◀────────────────┘ ran out
        ▼
 check everything again
        ─▶ draft? ── yes ──▶ Esc Esc (draft → input history), confirm the box is empty
        ─▶ Ctrl+C, Ctrl+C ─▶ wait until only the shell is left (≤ 10 s)
        ─▶ herdr agent start <name> --kind claude --pane <id> --
               <carried-over flags> [--permission-mode <live>] --resume <session id>
        ─▶ confirm: same session id, new version ─▶ done
        ─▶ had a draft? ── yes ──▶ Up (recall it), compare with the original
        (any step fails ─▶ stop, never kill, record failed)
```

Details:

- **Pairing panes and sessions.** herdr reports the Claude session id of each pane
  (`agent_session`). Session files are matched by that id, and `pane process-info` must
  show the same PID in the foreground before anything is sent. A session whose directory
  differs from the pane's shell directory (for example one started with `--worktree`) is
  never restarted, because `claude --resume` would run in the wrong place.
- **Re-checks.** Right before the first key, and again after the countdown, the pane's
  herdr status, its session id, the session file's status, the foreground process and the
  screen are read again. A countdown popup that was shown but did not answer blocks the
  restart, because it may still be on screen.
- **Flags.** `src/args.ts` keeps an allow-list of flags that describe how a session runs
  and a list of flags that select or create sessions. Unknown flags are dropped, because a
  misread value could become a prompt.
- **Permission mode.** The mode shown in Claude's footer is passed with
  `--permission-mode`. Without an indicator, the CLI's name for the default mode
  (`manual`, read once per version from `claude --help`) is passed, so a `defaultMode` from
  settings cannot make the resumed session more permissive.
- **Folder trust.** A restarted Claude asks "Do you trust this folder?" unless the folder
  is trusted permanently; the dialog's default answer exits. Trust is read from Claude's
  global config (`projects.<path>.hasTrustDialogAccepted`): the folder or a parent counts,
  but the search stops at the git repository root, and the home directory never counts
  (observed with Claude Code 2.1 on Windows). Untrusted sessions are never restarted; an
  unreadable config means "wait", not "give up".
- **Profiles.** Claude Code keeps settings, sessions, folder trust and the login in its config
  directory, `~/.claude` or `CLAUDE_CONFIG_DIR`. A session file does not name its directory, so
  a session belongs to the profile in whose folder the file lies, and folders shared by
  several profiles are left out. herdr's `agent start` always runs plain `claude` and cannot
  set a variable, so a profile's session is resumed by typing its launcher with
  `herdr pane run`. That command types into whatever runs in the pane, so the plugin first
  waits until herdr lists the shell and nothing else. On Windows herdr's list never shows
  other programs (`agent start` checks for them itself), so profiles are not supported there.
  The plugin also restores the pane's agent name, which
  `agent start` would do. The launcher, and not just the variable, belongs to the profile
  because aliases and wrappers often set more than the directory.
- **Typed arguments.** The pane's shell is not known before Claude has exited, which is too late
  to refuse. `src/shell.ts` therefore uses only what all supported shells read the same way
  and rejects the rest before the first key. herdr reports no arguments for agents under WSL;
  unknown arguments are refused too, because a bypass flag could be among them.
- **Failures.** Once the first key has been sent, every error ends in a recorded
  `failed` outcome (log, optional notification); the session is not tried again for this
  version.
- **Prompt box.** `src/screen.ts` reads an ANSI capture of the pane. The prompt box is the
  bottom-most block between two horizontal rules that starts with `❯`. Dim or grey text in
  it is a placeholder, not a draft. Option lists and dialog hints mean "not the prompt box".
- **Stopping.** Two `Ctrl+C` on an empty prompt exit Claude Code cleanly. A third is sent
  if needed. Nothing is ever killed (R16).
- **Starting.** For the default profile, `herdr agent start --kind claude` runs `claude` from `PATH`, which is the
  new version, quotes the arguments for the pane's shell, and waits until herdr detects
  the agent. herdr notices the exit a moment later than the plugin and until then rejects the
  start (`agent_name_taken`, `agent_pane_busy`). It does so before typing anything, so only
  these two errors are retried, for up to 15 seconds, and only while nothing but the shell
  runs in the pane: if the user has started something there, the plugin leaves it alone.

## Rejected alternatives

| Alternative | Why not |
|---|---|
| A Claude Code hook in each session that restarts itself (the approach of `restart_on_update` in the techne plugin) | A process cannot replace itself in its terminal; that approach opens a new tmux window or Windows Terminal tab, which takes the session out of herdr (R2). It also only runs when a turn ends, so an update that lands while everything is idle overnight is never applied. |
| Stopping the herdr server so its session restore resumes everything | Kills panes that run scripts and servers (R4), and drops launch flags. |
| herdr event hooks (`pane.agent_status_changed`, …) | Each event starts a new process; during active work that is dozens per minute for nothing (R11). Events also cannot measure "idle for two minutes" or notice an update that lands while nothing happens. |
| Disabling Claude Code's auto-updater and running `claude update` from the plugin | Turns off a core feature to hide a notice (R8). |
| Python | Not installed by default on Windows; requires per-platform launchers (`python3`, `py`, `python`). Node.js is present where Claude Code is commonly used and runs TypeScript directly (R13). |
| Starting a profile with `CLAUDE_CONFIG_DIR=… claude` instead of its launcher | Loses everything else the user's alias or wrapper sets, and the syntax differs between shells. |
| Exporting `CLAUDE_CONFIG_DIR` in the pane's shell before `herdr agent start` | Stays set after Claude exits: the next `claude` typed there would use the wrong account. |
| Passing `CLAUDE_CONFIG_DIR` with `--settings '{"env": …}'` | Not documented for this variable, and observed (2.1.356) to mix two profiles: login and settings of one, `.claude.json` of the other. |
| Reading `CLAUDE_CONFIG_DIR` from the running process instead of a setting | Works on Linux only without extra tools, and does not tell which command starts the profile. |
| Typing Claude Code's own `/restart` | Keeps the environment, but needs a Pro, Max or Ultra plan and a native install on macOS or Linux, not WSL. |
| A heartbeat file for single-instance | Needs periodic writes and a staleness timeout; a local socket gives the same guarantee for free and doubles as a control channel. |

## Known limitations

- **Draft recall** relies on Claude Code's input history (`Esc Esc`, then `Up`). If `Up`
  recalls a different entry, the plugin steps back to an empty prompt and the draft stays
  in the history and in the plugin log.
- **Effort set with `/effort` inside a session** is not visible from outside; the resumed
  session uses the effort from settings or from the original `--effort` flag.
- **Permission mode** is read from the footer text (`auto mode on`, `accept edits on`,
  `plan mode on`, `bypass permissions on`). A future change of these texts would make the
  plugin pass the default mode, which is the safe direction.
- **Agent names.** `herdr agent start` needs a name; panes without one get `cau-<pane>`
  (default profile only).
- **Profiles** are only recognized when `CLAUDE_CONFIG_DIR` comes from the environment. Set in
  `~/.claude/settings.json`, it moves the sessions but not `.claude.json` (observed with
  2.1.356), so folder trust cannot be read and the sessions wait.
- **herdr's own restore does not know profiles.** After a restart of its server it resumes with
  plain `claude --resume <id>`, so a profile's session is opened under the default account if
  `projects` is shared (observed with herdr 0.9.5; see R18 for when Claude Code asks first). herdr takes another command per
  pane, but it has to be reported again for every new session. The clock looks at sessions only
  after an update, so this is left to a hook in the README.
- **A profile's launcher must put its own flags first.** One that appends `--permission-mode`
  after the passed arguments overrides the live mode.
- **Configuration is per user**, shared by all herdr sessions on a machine (herdr keeps
  plugin config per user).
- **Screen heuristics** depend on Claude Code's UI. If a future version changes the prompt
  box, the plugin sees "prompt box not visible" and waits instead of acting.
