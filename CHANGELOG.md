# Changelog

All notable changes to `soloai-cli` will be documented in this file.

## [0.2.2] - 2026-12-31

### Changed
- **CLI wording**: cleaned remaining personal-facing `team` wording across `init`, `pull`, `status`, `doctor`, `uninstall`, `hooks`, `env`, and resource sync diagnostics (such as `OpenCode reads SoloAI instructions`, `Pulling repo...`, `Repo status:`, `## Culture (soloai)`, and `SoloAI rules:`), while keeping all TeamAI compatibility features (`soloai team` read-only company repos, attached team sources, and legacy marker/config support) intact.

## [0.2.1] - 2026-12-31

### Changed
- **Init**: changed the default local clone directory directly from `.soloai/team-repo` to `.soloai/repo` across `init`, workflow clones, `recall`, and `migrate`, and cleaned remaining `Team repo` / `teamai.yaml` / `Team skills` wording in `soloai init` output.

## [0.2.0] - 2026-12-31

### Changed
- **Rules**: renamed inlined user-scope instruction block markers from `<!-- [soloai:team-rules:start/end] -->` to `<!-- [soloai:solo-rules:start/end] -->` and updated related `doctor` / `pull` diagnostics. Existing legacy `[soloai:team-rules]` blocks are automatically migrated on the next `soloai pull` without duplicating content, and remain recognized by `soloai uninstall`.

### Fixed
- **Uninstall**: fixed `createdBySoloai()` to match `<!-- [soloai:` prefixes instead of `<!-- [teamai:`, so empty instruction files created exclusively by SoloAI (`AGENTS.md`, `CLAUDE.md`, etc.) are cleanly deleted on uninstall.

## [0.1.4] - 2026-12-24

### Fixed
- **Codex**: omit rolled-back turns (`thread_rolled_back`) and their tool outputs when replaying archived rollouts, and exclude inherited parent token totals from forked Codex sessions.
- **CodeBuddy & WorkBuddy**: keep earlier tool result names in CodeBuddy CLI, WorkBuddy, and WorkBuddy Pro when later turns reuse a call ID, and count subsequent `model-usage` records after a zero-counter message record.
- **Copilot**: follow nonblank `session.resume` workspace `cwd` updates when listing and migrating resumed Copilot CLI sessions.
- **Pi**: omit `bashExecution` entries flagged with `excludeFromContext: true` from session titles and migrated messages.
- **Roles**: preserve per-type namespaces when running `roles update`.

## [0.1.3] - 2026-12-23

### Fixed
- **OpenCode**: reject partial answers when OpenCode 1.x reports a provider error after text, keep follow-up text after tool calls when migrating split replies, and honor MCP request timeouts in OpenCode config and V2 plugin.
- **Cursor & Hooks**: resolve Cursor hooks in the session workspace instead of `~/.cursor`, defer Claude Code login shell on Windows with WMI escape, and remove empty untracked `.claude/settings.local.json` when the last hook leaves on pull.
- **Codex**: deduplicate replayed response usage records so token usage is counted once, and keep `tool_result` messages inside the requesting turn during Codex migration.
- **CodeBuddy & WorkBuddy**: preserve explicit tool errors on incomplete results during session migration, wait for the latest IDE request usage after Stop, and keep earlier tool result names when later turns reuse a call ID.
- **MCP & Security**: keep user-edited MCP servers (and their folders) when dropped on pull, and enforce `allowedHosts` and `allowedCommands` after placeholder expansion.
- **Session Migration**: prefer exact session ID matches over sibling prefix matches (e.g. `<id>-backup`), and offer only writable targets in the interactive picker.
- **Workflows, Runtime & Skills**: prevent parallel 429s from doubling retry backoff, preserve UTF-16 surrogate pair boundaries in bounded sandbox streams, and pair skill tool results with the nearest preceding call when IDs repeat.
- **Benchmarks, Models, Uninstall & Globs**: keep cached benchmark suites when a manifest cannot be read, preserve default model order when configuring protocols, track `createdAgentDirs` on uninstall, judge symlinks replacing removed copies as external, and memoize `matchGlob` against `**` backtracking.
- **Docs**: check anchors in mixed-case Markdown extensions.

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
