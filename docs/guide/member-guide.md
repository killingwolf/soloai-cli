# Member Guide

> Part of the [SoloAI CLI Usage Guide](../usage-guide.md).

## Member Onboarding

```bash
npm install -g soloai-cli
cd /path/to/my-workspace
soloai init https://github.com/your-org/your-repo
```

This machine:

```bash
soloai init https://github.com/your-org/your-repo --scope user
```

Skip the platform token and use your existing SSH key or Git credentials:

```bash
soloai init https://gitlab.example.com/yourgroup/yourrepo --provider git
```

This only affects your machine. `push` pushes the branch; open the PR/MR on the Git host yourself.

Read-only, no git:

```bash
soloai init --http https://your-team-host/api --token <api-key>
```

An agent access token (`sk-`) works for one agent only. Pass that agent with `--agent <tool>`; each agent then keeps its own token. While an agent's current token still works, a new one for the same agent is not used, so its delivered models keep working.

To deliberately replace a working token, pass `--replace-token --token <new-key>` to `init --http` or `source add-http`. An `sk-` token still belongs to one agent, so pass `--agent <tool>` with it, as before; SoloAI uses the new token without probing the old one and keeps the other agents' credentials and workspace bindings at the same endpoint. A shared `hk-` key is replaced without this option, so it only changes an `sk-` token. `--force` still controls replacing the existing initialization, not token selection:

```bash
soloai init --http https://your-team-host/api --agent workbuddy --token <new-key> --force --replace-token
```

Binding the new token can invalidate the old one at the backend. This option changes the connection credential, not the keys in existing model files; those still need a successful model configuration sync.

Then enroll each workspace you want synced: run `soloai bind-project` once there. Binding it to a ClawPro project is optional — add `--skip` to stay unbound, and no prompt asks again. A worktree inherits its main checkout's choice. The HTTP agent leaves a workspace where this never ran alone, saying so once per session; a workspace enrolled but still pending a project keeps asking in each new chat (and after a pause) until it is bound or skipped, and a non-interactive `soloai bind-project` lists the account's projects so a setup script can act on them.

For a Knot A2A device on Linux, enroll with `soloai init --http <endpoint> --agent knot --token <agent-access-token>`. Run `soloai bind-project --agent knot` from the Bot's approved workspace to list available projects, then bind that exact directory with `soloai bind-project --agent knot --project-id <id>` (or withdraw with `--unbind`).

Running it again with the same endpoint and key keeps them. Moving to another endpoint or key needs `--force`, and without it nothing is changed:

```text
$ soloai init --http https://new-host.example/api --token <new-key>
...
✖ The HTTP local agent already uses https://your-team-host/api. Re-run with --force to replace it with https://new-host.example/api.
$ soloai init --http https://new-host.example/api --token <new-key> --force
```

```bash
soloai doctor
soloai list
```

## Day-to-Day Use

### Auto-sync

A session start runs a background pull. For git teams, it reuses a successful refresh for 60 seconds. Overlapping starts wait for the same scope's sync lock, then check local delivery from the refreshed clone. New checkouts and tool targets still receive their resources. A failed fetch or submodule update is not recorded as a refresh, so the first start after those 60 seconds retries it. Run `soloai pull` to fetch immediately, or when the tool has no session-start hook.

`pull` leaves a skill, rule, or agent you changed.

```bash
soloai pull
soloai pull --dry-run
```

### Team packages

```bash
soloai packages
```

When the team's `packages` change, session start asks you to run that. It does not install them.

### Excluding skills you don't need

```bash
soloai skill exclude add using-superpowers
soloai pull

soloai skill exclude remove using-superpowers
soloai pull
```

This only affects your machine.

The same list excludes a team MCP server by name, for a member who already runs their own server of that name:

```bash
soloai skill exclude add tracker
soloai pull
```

`pull` then leaves that server out, and `soloai doctor` stops reporting it.

The list holds names, not kinds: excluding `tracker` leaves out both a skill and an MCP server the team calls `tracker`.

### Push local resources

```bash
soloai push
soloai push --role pm
```

A new skill, rule, or agent asks which directory it goes to. The choices come from your role and the active projects. An open pull request is updated in place.

Push screens what it delivers for secrets (#2023). A file whose content matches a precise secret shape (vendor token prefixes, PEM blocks, JWTs, bearer headers) refuses the push; a loose `key=value` pair or a value of a local environment secret warns and pushes anyway. The report names the file, the line and the matched label, and prints either way; `--allow-secrets` pushes past a refusal on purpose.

### Check status

```bash
soloai status
```

### Role management

```bash
soloai roles list
soloai roles set hai   # unless the team assigns roles (below)
soloai pull
```

How roles are defined: [Distribution mechanism](./distribution.md#roles-and-projects). A team that assigns roles in `manifest/members.yaml` decides yours: `roles list` shows them, `roles set` is refused, and a change goes through that file — see [Assigning roles in the team repo](./distribution.md#assigning-roles-in-the-team-repo).

### Tag subscriptions

```bash
soloai tags list
soloai tags subscribe frontend testing
soloai tags unsubscribe testing
soloai pull
```

## Commit Co-Author Attribution

In the team repo's `soloai.yaml`:

```yaml
sharing:
  coAuthor:
    enabled: false
```

`false` removes the commit trailer. `true` keeps it. Leave the block out and soloai does not change each tool's own setting.

`coAuthorEnabled` in `~/.soloai/config.yaml` on your machine wins. The next `soloai pull` writes each tool's config.

## Auto-Compact Threshold

In the team repo's `soloai.yaml`:

```yaml
sharing:
  autoCompact:
    tokens: 400000
```

AI tools then compact a conversation at their next compaction check once its context reaches about 400K tokens; a long turn can run a little past it before that check. Each tool takes the number its own way:

| Tool | Setting written |
|------|-----------------|
| Claude Code, TClaude | `settings.json` `autoCompactWindow` = tokens + 33K |
| CodeBuddy, WorkBuddy | `settings.json` `autoCompactWindow` = tokens ÷ the tool's mid-turn ratio (0.92, or WorkBuddy's 0.9) |
| Codex, TCodex | `config.toml` `model_auto_compact_token_limit` = tokens |
| DeepSeek Harness | `cordis.patch.yml` row `compaction-basic`, one ratio per model |

A tool still compacts by its model's own window when that is smaller, so a model with a small window is not affected. soloai skips a tool and says why when the tool cannot take the number: an environment variable overrides the setting, a custom CodeBuddy model has no `maxInputTokens`, or no DeepSeek Harness model fits. Cursor has no such setting. Restart the tool after a pull.

These files are shared by the machine, so one scope decides: the user scope when there is one, else the workspace the pull runs in. A value you set yourself is never overwritten. `autoCompactTokens` in that scope's config wins; `0` opts out. When the team drops the block, the next `soloai pull` removes the values soloai wrote.

## Keeping Delivered Files Out of Git

```yaml
sharing:
  gitExclude:
    enabled: true
```

`soloai pull` lists the paths it delivered in this clone's `.git/info/exclude`. It does not change `.gitignore`. The tools still load the files. `git status` does not show them.

In a team in self mode, these tools' committed hook settings keep only soloai's built-in hooks, so a fresh clone still has them. The team's own hooks go to the file beside them that the tool reads as yours:

| Tool | Committed | Team hooks |
|---|---|---|
| Claude Code | `.claude/settings.json` | `.claude/settings.local.json` |
| CodeBuddy | `.codebuddy/settings.json` | `.codebuddy/settings.local.json` |
| Qoder | `.qoder/settings.json` | `.qoder/settings.local.json` |

`gitExcludeEnabled` in this project's local config wins. The next pull applies it.
