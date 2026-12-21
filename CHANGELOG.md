# Changelog

All notable changes to `soloai-cli` will be documented in this file.

## [0.1.2] - 2026-12-21

### Fixed
- **Agents**: automatically remove previously delivered agent copies on the next `soloai pull` when an agent is deleted from the store.
- **Rules**: cleanly remove SoloAI-created `rules/` directories once their last rule is removed, while preserving user-created directories.
- **Maintenance security**: enforce strict repository boundary containment on `quality-update`, `draft-context`, and `write-draft` paths.
- **Scorers**: release and safely reclaim abandoned pass start keys using a serialized file lock when a scoring driver fails or exits unexpectedly.
- **Workflows**: preserve the latest usage-limit reset timestamp across parallel workflow steps.
- **Init**: avoid seeding empty tool directories for known agents that `pull` does not deliver to in the active scope.
- **Lint & Tests**: ported upstream `oxlint-plugin-soloai` rule fixes and Windows/clock test stability improvements.

## [0.1.1] - 2026-12-16

### Changed
- Rewrote CLI `--help` command/subcommand descriptions, option help text, and common runtime messages to personal-first SoloAI phrasing (keeping `team` wording only for read-only company TeamAI compatibility commands: `soloai team`, `soloai conflicts`, and `soloai pull`).
- Hid legacy namespace commands (`roles`, `projects`) from top-level `soloai --help` while preserving backward-compatible invocation.
- Added `--ref <ref>` as the primary option on `soloai pull` (keeping `--team-ref` as a compatible alias).
- Configured pure npm OIDC Trusted Publishing in `.github/workflows/release.yml`.

## [0.1.0] - 2026-12-15

Initial open-source release of **SoloAI CLI** (`soloai-cli` / `soloai`).

### Added
- **Pure Local Mode** (`soloai init` / `soloai init --local [dir]`): manage personal skills, rules, agents, MCP servers, env vars, models, hooks, workflows, and scorers in `~/.soloai/repo` with zero Git setup required.
- **Personal Git Direct-Push Mode** (`soloai init <repo>`): `soloai push` and `soloai remove` commit and push directly to your default branch (optional `--pr` / `--branch` supported).
- **Cross-Tool Agent Harness Sync**: deliver resources across Claude Code, Codex, Cursor, CodeBuddy, WorkBuddy, OpenCode, Copilot, Windsurf, Gemini CLI, and more.
- **Read-Only Company TeamAI Compatibility** (`soloai team add` / `link-local` / `list` / `enable` / `disable` / `remove`): consume company TeamAI repositories (`teamai.yaml`, `manifest/roles.yaml`, `manifest/projects.yaml`, `culture.md`) without modifying them or polluting them with personal pushes.
- **Personal vs Team Conflict Resolver** (`soloai conflicts` + Dashboard panel): defaults to `ask` policy with content-hash caching in `~/.soloai/conflicts.yaml`, `personal` / `team` / `both` choices, non-interactive Hook pending queue (`pending-conflicts.json`), and automatic cleanup on detach.
- **Local Web Dashboard & Token Tracking** (`soloai dashboard`): monitor live sessions, token usage & cost, personal resources, workflow runs, scorers, benchmarks, and Team & Conflicts.
- **Local Workflow Engine, Memory, Session Migration & Webhooks**: full local `workflow`, `score`, `benchmark`, `self-improvement`, `recall`, `codebase`, `session`, and `webhook` (`json`, `feishu`, `wecom`) support.
