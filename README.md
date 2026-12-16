# SoloAI CLI

[![npm version](https://img.shields.io/npm/v/soloai-cli.svg)](https://www.npmjs.com/package/soloai-cli)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org)

Personal-first AI coding harness — sync your skills, rules, agents, MCP servers, env, memory, and local workflows across every AI coding tool, with seamless read-only compatibility for company TeamAI repositories.

[中文文档](./README.zh-CN.md)

## Install

```bash
npm install -g soloai-cli
```

Or run without a global install:

```bash
npx soloai-cli --help
```

Requires **Node.js >= 20**.

## Features

- **Cross-tool Agent Harness Sync**: One personal store (`~/.soloai/repo` or your own Git repo) synced into Claude Code, Codex, Cursor, CodeBuddy, WorkBuddy, OpenCode, Windsurf, Copilot, Gemini CLI, and more.
- **Zero-friction Modes**:
  - **Pure Local Mode** (default): `soloai init` or `soloai init --local [dir]` — no Git remote required.
  - **Personal Git Mode**: `soloai init <owner/repo>` — `soloai push` directly commits & pushes to your default branch (no PR required; pass `--pr` if you want a PR).
- **Local Web Dashboard & Token Tracking**: `soloai dashboard` monitors live sessions, token usage & cost, personal resources, workflow runs, scorers, benchmarks, and conflict resolution.
- **Personal Memory & Session Migration**: `soloai recall` / `soloai import` / `soloai codebase` for local knowledge; `soloai session` to move conversations across tools.
- **Local Workflow Engine & Webhooks**: Run multi-step workflows, scorers, benchmarks, and self-improvement loops locally or in sandboxes, with `json`, `feishu`, and `wecom` webhook notifications.
- **Company TeamAI Compatibility + Conflict Resolution**:
  - Attach any company TeamAI repo **read-only**: `soloai team add <repo-url> [--role <id>]` or `soloai team link-local` (auto-detects `~/.teamai/repo`).
  - Personal pushes never touch or pollute the company repo.
  - Conflicts default to **`ask`** (`personal` / `team` / `both`), persisted by content hash in `~/.soloai/conflicts.yaml` and manageable via `soloai conflicts` or `soloai dashboard`.

## Quick Start

```bash
# Option 1: Pure local mode (no Git repo needed)
soloai init
soloai pull

# Option 2: Personal Git repo (direct push, no PR required)
soloai init your-user/my-ai-dotfiles
soloai push --all

# Optional: Attach a company TeamAI repo read-only
soloai team add https://github.com/org/team-ai-repo --role dev
# Or link an existing ~/.teamai/repo installation
soloai team link-local

# Inspect or resolve Personal vs Team conflicts
soloai conflicts
soloai conflicts resolve
soloai conflicts policy ask   # ask (default) | personal | team

# Open the local Dashboard
soloai dashboard
```

## Acknowledgments

SoloAI CLI is built upon the open-source foundation of [Tencent/teamai-cli](https://github.com/Tencent/teamai-cli) (MIT License) and refactored for personal-first workflows with read-only TeamAI compatibility.

## License

[MIT](./LICENSE) — Copyright (C) 2026 `killingwolver@gmail.com`.
