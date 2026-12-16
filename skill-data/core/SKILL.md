---
name: core
description: >-
  SoloAI daily workflow: route a /soloai request, sync personal resources with pull and push,
  attach read-only company TeamAI repos, resolve conflicts, inspect status, and diagnose with doctor.
---

# SoloAI — daily workflow

You are guiding a user through **SoloAI** (`soloai`), a personal-first AI coding harness. Run the commands for the user and only ask when you need a choice.

## Start here

Look at what the user typed after `/soloai`.

**If they gave NO scenario right after a SoloAI friction reminder**, load `soloai skill get share` and follow it.

**If they gave NO scenario otherwise** (bare `/soloai`), print the menu below and wait:

```
SoloAI — Personal AI Coding Harness

Usage examples:

  🚀  Initialize SoloAI (local store or personal Git repo):
      /soloai Set up SoloAI on this machine

  🔄  Sync skills, rules, agents, and MCP across all AI tools:
      /soloai Sync my AI skills and rules

  🏢  Attach a company TeamAI repo (read-only) & manage conflicts:
      /soloai Attach my company TeamAI repo https://...

  📊  Open the local dashboard (sessions, tokens, workflows, conflicts):
      /soloai Open the SoloAI dashboard

  💡  Capture what this session taught you into personal learnings:
      /soloai Share what this session taught me

  🗑️  Remove SoloAI from this machine:
      /soloai Uninstall SoloAI
```

| The user wants to… | Command / Skill |
|---|---|
| Set up local mode, personal Git repo, attach TeamAI repo, or uninstall | `soloai skill get setup` |
| Save local skills/rules/agents/MCP to personal store | `soloai push` (direct local save or direct Git push; `--pr` optional) |
| Sync personal + attached TeamAI resources to all AI tools | `soloai pull` |
| Attach/list/remove read-only company TeamAI repos | `soloai team add <url>`, `soloai team link-local`, `soloai team list`, `soloai team remove <name>` |
| Inspect or resolve Personal vs Team conflicts | `soloai conflicts`, `soloai conflicts resolve`, `soloai conflicts policy ask\|personal\|team` |
| Capture session learnings into personal memory | `soloai skill get share` |
| Build a codebase architecture wiki | `soloai skill get wiki` |
| Run a local workflow | `soloai skill get workflow` or `soloai skill get workflow-local` |
| Open the local Dashboard | `soloai dashboard` |
| Inspect status or diagnose | `soloai status` · `soloai doctor` |

## Global rules

1. Reply in the user's language; keep CLI commands, flags, URLs, and paths verbatim.
2. Prefer pure local mode (`soloai init --local`) when the user does not want a remote Git repo, or personal Git repo (`soloai init <owner/repo>`) for multi-machine sync.
3. Attached company TeamAI repositories are **always read-only** — personal `soloai push` never writes to them.
4. Default conflict policy between personal and team resources is **`ask`** (`personal` / `team` / `both`). Never silently overwrite a user's personal resource.
5. Check `soloai <command> --help` for exact flags before guessing.
