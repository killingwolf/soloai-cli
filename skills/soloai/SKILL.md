---
name: soloai
description: >-
  Personal-first AI coding harness — SoloAI manages your personal AI skills, rules, agents, MCP,
  docs, env, memory, and local workflows across AI coding tools (Claude Code, Codex, Cursor,
  CodeBuddy, WorkBuddy, OpenCode, and more), in pure local mode or with a personal Git repo.
  Also supports attaching company TeamAI repositories read-only with Personal vs Team conflict
  resolution (`ask` by default). Triggers include "set up soloai", "sync my skills", "attach team
  repo", "resolve conflicts", "personal knowledge base", "share what I learned", "run a workflow",
  and running /soloai.
allowed-tools: Bash(soloai skill:*), Bash(npx soloai-cli skill:*), Bash(soloai list workflows:*), Bash(npx soloai-cli list workflows:*), Bash(soloai workflow start --describe:*), Bash(soloai workflow next:*), Bash(soloai workflow report:*), Bash(soloai workflow respond:*), Bash(soloai conflicts:*), Bash(soloai team:*)
---

# SoloAI

Personal-first AI coding harness — manage your own skills, rules, agents, MCP servers, memory, and local workflows across every AI coding tool, with seamless read-only compatibility for company TeamAI repositories.

Install: `npm i -g soloai-cli@latest` (Node.js >= 20).

## Start here

This file is a discovery stub, not the full usage guide. Load instructions from the installed CLI so guidance matches your version:

```bash
soloai skill get core             # daily work: init (--local or personal git), pull, push, team, conflicts, status, doctor
soloai skill get core --full      # adds full command reference and troubleshooting
```

## Specialized workflows

```bash
soloai skill get setup            # initialize local store or personal Git repo, attach read-only TeamAI repo
soloai skill get wiki             # codebase architecture reverse-engineering and personal knowledge base
soloai skill get share            # capture what this session taught you into personal learnings (recall)
soloai skill get workflow         # run a workflow interactively from this coding session
soloai skill get workflow-local   # run a workflow unattended locally or in a sandbox
```

## TeamAI compatibility & conflict resolution

- Attach a company TeamAI repo read-only: `soloai team add <repo-url> [--role <id>]` or `soloai team link-local` (auto-detects `~/.teamai/repo`).
- Personal pushes never write to attached TeamAI repos.
- Conflicts default to `ask` (`personal` / `team` / `both`). Inspect or resolve anytime with `soloai conflicts` or `soloai dashboard`.
