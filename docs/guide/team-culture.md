# Team Culture

> Part of the [SoloAI CLI Usage Guide](../usage-guide.md).

---

Put `culture.md` at the root of the team repo. `soloai pull` writes it into each installed AI tool and leaves everything outside the markers alone.

## Creating culture.md

```markdown
---
company:
  name: Acme Corp
  mission: Build great things
  values:
    - Innovation
team:
  name: Platform Team
  mission: Enable developers to ship faster
---
```

`company.name` and `team.name` are required. Markdown after the frontmatter is included as written.

### Where the blocks go

They are not written into the project's `AGENTS.md`. Each tool gets its own file, or the text is added when a session starts:

| Tool | User scope | Workspace scope |
|---|---|---|
| Claude Code | `~/.claude/CLAUDE.md` | `.claude/rules/soloai-context.md` |
| Codex family | `$CODEX_HOME/AGENTS.md` | session-start hook |
| Cursor | `~/.cursor/rules/soloai-context.mdc`; in a workspace outside the home directory, the session-start hook | `.cursor/rules/soloai-context.mdc` |
| CodeBuddy, WorkBuddy | each tool's user file | one shared `.codebuddy/rules/soloai-context.md` |
| Qoder | `~/.qoder/rules/soloai-context.md` | `.qoder/rules/soloai-context.md` |
| Qoder CN | `~/.qoder-cn/rules/soloai-context.md` | shared `.qoder/rules/soloai-context.md` |
| Kiro | `~/.kiro/steering/soloai-context.md` | `.kiro/steering/soloai-context.md` |
| Trae | `~/.trae/user_rules/soloai-context.md` | `.trae/rules/soloai-context.md` |
| Trae CN | `~/.trae-cn/user_rules/soloai-context.md` | shared `.trae/rules/soloai-context.md` |
| OpenCode | `$OPENCODE_CONFIG_DIR/soloai-context.md` when set, otherwise `${XDG_CONFIG_HOME:-~/.config}/opencode/soloai-context.md` | `.opencode/soloai-context.md` |
| Pi | `$PI_CODING_AGENT_DIR/AGENTS.override.md` when set and present, otherwise `$PI_CODING_AGENT_DIR/AGENTS.md`; the same paths under `~/.pi/agent` when unset | an extension adds them to the system prompt |
| Oh My Pi | its user file | an extension adds them to the system prompt |
| Hermes | `$HERMES_HOME/SOUL.md` | the Hermes plugin |
| ZCode | `~/.zcode/AGENTS.md` | session-start hook |
| DeepSeek Harness | `$DSH_HOME/AGENTS.md` (`~/.dsh/AGENTS.md` when unset) | session-start hook |
| JoyCode | `$JOYCODE_HOME/rules.txt` when set, otherwise `~/.joycode/rules.txt` | none |
| Muse Code | `${XDG_CONFIG_HOME:-~/.config}/muse/AGENTS.md` | session-start hook |
| Antigravity | `~/.gemini/config/rules/soloai-context.md` | `.agents/rules/soloai-context.md` |

## Viewing the result

```bash
soloai pull
```

The file then contains a block from `<!-- [soloai:culture:start] -->` to `<!-- [soloai:culture:end] -->`.
