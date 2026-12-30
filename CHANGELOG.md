# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the
project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `profiles` setting for several Claude accounts on one machine (Linux and macOS), each with
  its own `CLAUDE_CONFIG_DIR`. Their sessions are now updated too, and always resumed with the
  command that belongs to the profile. (#7, thanks @mauro-mascia for the report and a first
  implementation)

### Changed

- The status popup says that no countdown can open for the focused pane while it is open.

### Fixed

- Launch flags that an alias or wrapper adds on every start no longer pile up on the command
  line, one more copy per restart.

## [0.2.1] - 2026-12-23

### Fixed

- A pane could be left at the shell prompt, without Claude, with `agent start failed: agent
  name … is already used`. herdr notices the exit of the old Claude a moment later than the
  plugin; the start is now repeated until herdr has released the pane (up to 15 seconds).

## [0.2.0] - 2026-10-04

### Added

- `live` and `dry-run` actions: switch dry run off or on without editing `config.json`
  (other settings are kept), start the background process if needed and apply at once.
  Installing and going live is now one line:
  `herdr plugin install 0xMMA/herdr-claude-autoupdate --yes && herdr plugin action invoke claude-autoupdate.live`.

## [0.1.0] - 2026-10-04

### Added

- Background clock with an idle mode (one `stat()` per interval) and an update mode that
  only runs while outdated Claude Code sessions exist.
- In-place restart of idle, outdated Claude Code panes with the live session id, the
  original launch flags and the live permission mode.
- Unsent prompt drafts are moved through Claude Code's input history and restored.
- Countdown popup before restarting the focused pane; any key cancels.
- `claude_path` setting, and a search of the standard install locations when herdr's
  server `PATH` lacks `claude`.
- Dry-run mode (default), status popup, `tick`, `ensure-clock`, `restart-clock` and `stop-clock` actions.
- Safety checks: sessions in folders Claude does not trust permanently (e.g. the home
  directory), sessions started in another directory (`--worktree`) and panes showing a
  dialog are never restarted; a pane that has to wait does not hold up the others.
- Requirements specification (`docs/requirements.md`) and design notes (`docs/design.md`).

[Unreleased]: https://github.com/0xMMA/herdr-claude-autoupdate/compare/v0.2.1...HEAD
[0.2.1]: https://github.com/0xMMA/herdr-claude-autoupdate/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/0xMMA/herdr-claude-autoupdate/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/0xMMA/herdr-claude-autoupdate/releases/tag/v0.1.0
