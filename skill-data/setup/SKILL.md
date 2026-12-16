---
name: setup
description: >-
  SoloAI setup and lifecycle: initialize pure local mode or a personal Git repo, attach read-only
  company TeamAI repositories, link existing ~/.teamai installations, and uninstall.
---

# SoloAI — setup and lifecycle

## Prerequisites

```bash
node --version      # must be >= 20
soloai --version    # install with: npm install -g soloai-cli
```

## Choose setup mode

1. **Pure Local Mode (default — no Git repo required)**:
   ```bash
   soloai init
   # or with a custom directory:
   soloai init --local ~/my-ai-store
   soloai pull
   ```
   Creates `~/.soloai/repo` with `soloai.yaml`, `profile.md`, and resource folders (`skills/`, `rules/`, `agents/`, `mcp/`, `env/`, `hooks/`, `models/`, `workflows/`, `scorers/`).

2. **Personal Git Repo Mode (multi-machine sync, direct push without PR)**:
   Supported Git providers: `github`, `gitlab`, `gitcode`, `codeup`, `git`.
   ```bash
   soloai init https://github.com/<user>/<repo>
   soloai pull
   ```
   `soloai push` directly commits and pushes to the default branch (pass `--pr` if you explicitly want a branch & pull request).

3. **Optional: Attach a Company TeamAI Repository (Read-Only)**:
   ```bash
   soloai team add https://github.com/<org>/<team-repo> --role <role-id>
   # Or link an existing local ~/.teamai/repo without modifying it:
   soloai team link-local
   ```
   Conflicts between personal and team resources default to **`ask`** (`personal` / `team` / `both`), persisted in `~/.soloai/conflicts.yaml`.

4. **Finish with verification**:
   ```bash
   soloai doctor
   soloai status
   ```

## Uninstall

```bash
soloai uninstall
```
Removes SoloAI hooks and delivered files cleanly without touching attached read-only TeamAI repos.
