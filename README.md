# herdr-claude-autoupdate

[![CI](https://github.com/0xMMA/herdr-claude-autoupdate/actions/workflows/ci.yml/badge.svg)](https://github.com/0xMMA/herdr-claude-autoupdate/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A [herdr](https://herdr.dev) plugin that moves idle Claude Code panes onto the newly
installed Claude Code version: **in place, same session, same flags, draft kept.**

Claude Code updates itself in the background, but every running session keeps the old
binary until it is restarted. With a dozen sessions in herdr, that means an "update
installed, restart to apply" notice at the worst moment and a manual restart round.
This plugin does the restart for you, one pane at a time, when the pane is really idle.

- **In place:** the pane, tab and workspace stay the same; no new terminals.
- **Same conversation and flags:** resumes the live session id with the original
  launch flags (`--model`, `--add-dir`, `--mcp-config`, ...) and the current permission mode.
- **Only when idle:** Claude and herdr must both report idle, the session must have been
  quiet for 2 minutes, and no dialog may be open.
- **Unsent drafts survive:** a half-typed prompt is moved through Claude's input history and put back.
- **Focused pane:** a 5-second countdown popup; any key cancels.
- **Other panes are never touched:** scripts, servers and shells keep running.
- **Costs nothing while idle:** one `stat()` per minute until an update arrives. The
  sleeping Node.js process uses practically no CPU and about 60–90 MB of memory.
- **Linux, macOS and Windows**, no runtime dependencies.

The full specification is in [docs/requirements.md](docs/requirements.md), the design in
[docs/design.md](docs/design.md).

## How it works

```
 every 60 s:  stat(claude launcher) ── unchanged ──▶ sleep
                      │ changed (Claude's auto-updater installed a new version)
                      ▼
 ~/.claude/sessions/*.json: which sessions run an older version?
                      ▼
 for each such pane, when idle:  Ctrl+C, Ctrl+C ─▶ herdr agent start --kind claude --
                                 <same flags> --resume <same session>
```

The plugin never installs updates itself; Claude Code's own updater keeps doing that.

## Requirements

- herdr 0.9.3 or newer, with herdr's Claude Code integration installed
  (`herdr integration install claude`; check with `herdr integration status`). It tells
  herdr which session runs in which pane; without it no pane can be matched. With
  [several accounts](#several-claude-accounts) it is needed once per config directory.
- Node.js 22.18 or newer on the `PATH` of the herdr server (`node --version`)
- Claude Code installed with the native installer, npm, Homebrew or WinGet. The plugin
  looks for `claude` on the herdr server's `PATH` and in the standard install locations;
  see `claude_path` below if yours is elsewhere.

## Installation

Install it on **every machine that runs a herdr server** with Claude panes. Plugins run on
the server they are installed on, and each server only handles its own panes, also when
you attach to it as a remote machine.

Try it first in **dry-run mode**, where it only logs what it would do:

```sh
herdr plugin install 0xMMA/herdr-claude-autoupdate --yes
herdr plugin action invoke claude-autoupdate.ensure-clock
herdr plugin action invoke claude-autoupdate.status   # what it would restart, and why
```

Then go live:

```sh
herdr plugin action invoke claude-autoupdate.live
```

Or do both in one go:

```sh
herdr plugin install 0xMMA/herdr-claude-autoupdate --yes && herdr plugin action invoke claude-autoupdate.live
```

`ensure-clock`, `live` and `dry-run` start the background process right away if it is not
running; after that herdr starts it on every server start. `live` sets `"dry_run": false`
in `config.json` and keeps your other settings; `dry-run` switches back, and also stops a
restart that is just about to send its first key.

For remote machines you can run it from your workstation over SSH (use a login shell so
`herdr` is on the `PATH`):

```sh
ssh <host> 'bash -lc "herdr plugin install 0xMMA/herdr-claude-autoupdate --yes && herdr plugin action invoke claude-autoupdate.live"'
```

### Updating the plugin

```sh
herdr plugin install 0xMMA/herdr-claude-autoupdate --yes && herdr plugin action invoke claude-autoupdate.restart-clock
```

Your `config.json` lives outside the plugin's code and is kept. The restart makes the
running background process load the new code.

## Configuration

`config.json` in the plugin's config directory (`herdr plugin config-dir claude-autoupdate`).
All settings are optional.

| Setting | Default | Meaning |
|---|---|---|
| `dry_run` | `true` | Log what would happen without touching any pane. |
| `interval_seconds` | `60` | How often to check (minimum 10). |
| `quiet_seconds` | `120` | How long a session must have been idle before it is restarted. |
| `countdown_seconds` | `5` | Length of the countdown popup for the focused pane. |
| `focused_unattended_minutes` | `30` | If the popup cannot be shown, restart the focused pane only after this much idle time. |
| `rescue_drafts` | `true` | Keep unsent drafts across the restart. `false`: panes with a draft wait instead. |
| `toast` | `false` | Show a herdr notification after each restart or failure. |
| `claude_path` | – | Use this `claude` launcher instead of searching the herdr server's `PATH` and the standard locations (`~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin`). It must be the same `claude` your panes start, and the launcher itself (e.g. `~/.local/bin/claude`), not a versioned binary under `~/.local/share/claude/versions/`, or updates are never noticed. |
| `profiles` | – | Further Claude config directories, each with the command that starts it: see [Several Claude accounts](#several-claude-accounts). |
| `fake_installed_version` | – | Testing only: pretend this Claude Code version is installed. |

### Several Claude accounts

*Linux and macOS only for now; on Windows the setting is ignored.*

Claude Code can stay signed in to several accounts at once when each one has its own
[`CLAUDE_CONFIG_DIR`](https://code.claude.com/docs/en/authentication#log-in-with-multiple-accounts),
usually behind an alias:

```sh
alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work claude'
```

Two steps make the plugin handle these sessions as well:

1. Install herdr's integration into each directory, so herdr knows their session ids:

   ```sh
   CLAUDE_CONFIG_DIR=~/.claude-work herdr integration install claude
   ```

   Skip this if the directory shares its `settings.json` with one that already has the
   integration, for example through a symlink. herdr would add its hook a second time.

2. List the command and its directory in `config.json`:

   ```json
   { "profiles": { "claude-work": "~/.claude-work" } }
   ```

The session is then resumed by typing `claude-work <same flags> --resume <same session>` into
the pane. The command can be an alias, a function or a script, as long as it passes its
arguments on to `claude`, after any flags of its own (`claude --model opus "$@"`). Plain
`claude` needs no entry: it stands for `~/.claude`, or for the `CLAUDE_CONFIG_DIR` that
herdr's server was started with. If only your shells export `CLAUDE_CONFIG_DIR`, add an entry
for `"claude"`.

The plugin leaves a session alone, and says so in the status, when it cannot be sure to bring
it back unchanged:

- two commands lead to the same `sessions` folder, for example through a symlink (sharing
  `projects` is fine), or a config directory was copied while the session was open;
- the session was started in bypass mode and you have switched it off since: if the flag is
  part of the command, it would be switched on again;
- a launch argument contains a line break, another control character, an apostrophe, a double
  backslash or a backslash at the end. The supported shells (sh, bash, zsh, ksh, fish,
  PowerShell 7.3+) do not agree on how to type these;
- herdr does not know the launch arguments, which is always the case under WSL.

If the command does not bring a session back, for example because of a typo, the other
sessions of that profile are spared until you change `config.json` or run the `tick` action,
or until the next Claude Code version.

A `CLAUDE_CONFIG_DIR` set in the `env` block of `~/.claude/settings.json` is not supported.

#### When herdr itself restarts

After a restart of its server, herdr resumes every Claude session with plain
`claude --resume <id>`, also those of a profile. **If your profiles share `projects`, the
session is then opened under the default account.** Claude Code 2.1.339 and later ask before
they continue a session of another account, but in our test with API keys it went on without
asking. If `projects` is not shared, Claude does not find the session. This plugin is not
involved in that, but there are two ways to avoid it:

- Turn resuming off in herdr's `config.toml`:

  ```toml
  [session]
  resume_agents_on_restore = false
  ```

- Or tell herdr the right command with a `SessionStart` hook in the `settings.json` of each
  profile, next to the one herdr has installed:

  <details>
  <summary>Hook that makes herdr resume a session with its profile's command</summary>

  Save it as `~/.claude/hooks/herdr-resume.sh`. It needs `jq` and expects the command to be
  named like the directory (`claude-work` for `~/.claude-work`); an alias works too. As with
  every restart of herdr, launch flags are not kept. If you already have a hook that calls
  `herdr pane report-agent`, append the command there instead.

  ```bash
  #!/usr/bin/env bash
  [ "${HERDR_ENV:-}" = 1 ] || exit 0
  session=$(jq -r .session_id) && [ -n "$session" ] || exit 0
  command=$(basename "${CLAUDE_CONFIG_DIR:-claude}")
  command=${command#.}
  {
    # herdr needs a moment to recognize Claude. Comparing the session keeps out a new
    # `claude -p` that runs inside this session and has inherited its pane.
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      sleep 0.5
      current=$("$HERDR_BIN_PATH" pane get "$HERDR_PANE_ID" | jq -r .result.pane.agent_session.value)
      [ "$current" = "$session" ] || continue
      "$HERDR_BIN_PATH" pane report-agent-session "$HERDR_PANE_ID" \
        --source claude-profile-resume --agent claude -- "$command" --resume "$session" && break
    done
  } >/dev/null 2>&1 &
  ```

  ```json
  { "hooks": { "SessionStart": [{ "hooks": [{ "type": "command", "command": "bash ~/.claude/hooks/herdr-resume.sh" }] }] } }
  ```

  Tested with herdr 0.9.5. Based on a hook by @mauro-mascia.

  </details>

## Actions

| Action | What it does |
|---|---|
| `claude-autoupdate.live` | Turn dry run off and make sure the background process runs. |
| `claude-autoupdate.dry-run` | Turn dry run back on: only log what would be restarted. |
| `claude-autoupdate.status` | Popup with the installed version, every outdated pane and why it is or is not restarted yet, and the recent log. |
| `claude-autoupdate.tick` | Run a full check now (also re-reads `config.json`). |
| `claude-autoupdate.ensure-clock` | Start the background process unless it is running. |
| `claude-autoupdate.restart-clock` | Restart it, e.g. after updating the plugin. |
| `claude-autoupdate.stop-clock` | Stop it until the next server start. |

Run them with `herdr plugin action invoke <action>` or bind them to keys in herdr's
`config.toml`. A plugin cannot declare key bindings itself.

## Safety

- Claude Code is only ever asked to exit with `Ctrl+C`. A process that does not exit is
  left running and reported; nothing is killed.
- Every check is repeated right before acting. A pane that starts working, gets focus,
  shows a dialog or gets typed into in the meantime is left alone.
- Each session gets one attempt per Claude Code version. A failure or a cancelled
  countdown is remembered until the next version.
- The session is never resumed with more permissions than it had: the live permission
  mode is passed explicitly, also when it is the default mode.
- A pane without a herdr agent name gets one (`cau-<pane>`), because `herdr agent start`
  needs a name.
- The plugin makes no network connections. Its log (`plugin.log` in herdr's plugin state
  directory, readable only by you on Linux and macOS) stays on your machine. It may contain
  the text of a rescued draft; values of `--mcp-config`, `--settings`, `--agents` and the
  system-prompt flags are masked.

See [SECURITY.md](SECURITY.md) for what the plugin is allowed to do.

## Troubleshooting

Start with the status action; it shows each outdated pane with the reason it is waiting.

| Status says | Meaning |
|---|---|
| `claude is busy` / `claude is shell` | Claude is working or running a shell command. It waits. |
| `quiet period` | The session became idle less than `quiet_seconds` ago. |
| `prompt box not visible (dialog open?)` | A question, permission prompt or menu is open. Answer it. |
| `unsent draft contains attachments` | Drafts with pasted text blocks or images are not moved. Send or clear it. |
| `focused and the countdown could not be shown` | Another herdr popup was open, for example the status. herdr shows one at a time. Close it; the plugin tries again after 3 minutes. |
| `waiting: …` | The pane was skipped right before acting (reason shown); it is retried after 3 minutes, other panes go first. |
| `session directory differs from the pane's shell directory` | The session lives in another directory (e.g. started with `--worktree`) and cannot be resumed in place. Restart it yourself. |
| `folder not trusted permanently` | Claude would ask "Do you trust this folder?" on start (always in your home directory, and in git repositories without their own trust entry). Restart it yourself, or start Claude there once and answer the trust question. |
| `not in a herdr pane on this server` | The session runs outside herdr, on another machine, or herdr's Claude integration is missing. It is never touched. |
| `failed: …` | See the log. The pane is not retried until the next Claude Code version. |
| `… did not bring a session back` | The profile's command failed in the pane; look there for the error. Fix it, then run the `tick` action. |
| A Claude pane is missing | It runs under another `CLAUDE_CONFIG_DIR`; see [Several Claude accounts](#several-claude-accounts). |
| `clock: NOT running` | Run the `ensure-clock` action. |
| `claude: not found`, or a different `claude` than your shell uses | herdr's server has its own `PATH`. Set `claude_path` in `config.json` to the launcher your panes run (`which claude` / `where claude`). |

## FAQ

**Why not just restart the herdr server?** That restarts every pane, including scripts
and servers, and resumes Claude sessions without their launch flags.

**Why not a Claude Code hook inside each session?** A process cannot replace itself in its
own terminal, so such hooks open new windows or tmux panes, outside herdr. They also only
run when a turn ends, so an update that lands overnight is never applied.

**Does it work with the stable and latest release channels?** Yes. It only compares the
version of the running session with the installed one.

**What about the pane I am typing in?** Before the focused pane is restarted, a 5-second
countdown popup appears. Any key cancels it (that key press goes to the popup, not to
Claude), and the pane then keeps its version until the next update. If you are not
looking, the restart happens and your unsent draft is put back into the prompt.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Please read the [code of conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE)
