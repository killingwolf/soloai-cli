# Default agents

English | [中文](README.zh-CN.md)

The agents soloai ships. Each `<name>.md` here is one agent, and needs no folder. The [guide](https://github.com/Tencent/soloai-cli/blob/main/docs/guide/sharing.md#replace-the-recall-agent) covers them in full.

## soloai-recall

The [recall rule](../rules/soloai-recall/README.md) and the [TodoWrite hint](../hooks/soloai-todowrite-hint/README.md) send the agent to this subagent before a task. Its frontmatter and its instructions are in `soloai-recall.md`.

- **Input**: The task in plain words, such as `fix flaky integration tests`
- **Output**: A summary of the team knowledge that applies to the task
- **Runs**: `soloai recall --caller soloai-recall`

## Which agent a member gets

```mermaid
flowchart TD
    pull([soloai pull]) --> on{Recall on?}
    on -- no --> none([No soloai-recall agent])
    on -- yes --> ns{"The team repo has agents/&lt;namespace&gt;/soloai-recall for a namespace active for this member?"}
    ns -- yes --> nsa([That namespace's agent])
    ns -- no --> root{The team repo has agents/soloai-recall?}
    root -- yes --> ra([The team's agent])
    root -- no --> ta([soloai's agent])
    classDef out fill:#2f8f4f,stroke:#1f6b39,color:#fff;
    classDef skip fill:#6b6b6b,stroke:#4a4a4a,color:#fff;
    class nsa,ra,ta out;
    class none skip;
```

Pull writes the agent into each tool's agents directory, in that tool's format. Delete the team's file, and the next pull puts soloai's agent back.

## Replace it

```yaml
# agents/frontend/soloai-recall.yaml
name: soloai-recall
description: Search the team knowledge base for a frontend task and return doc_ids
tools: [Bash, Read, Grep, Glob]
instructions: |
  Run `soloai recall --caller soloai-recall "<task>"` and read the top three hits.
  Return at most ten lines: doc_ids, file paths, and the one rule that applies.
```

| Key | Can change | Keep |
|---|---|---|
| `name` | No | `soloai-recall`. The recall rule and the TodoWrite hint call the agent by that name |
| `description` | Yes. It tells the tool when to call the agent | |
| `tools` | Yes | `Bash`, which runs `soloai recall` |
| `model` | Yes, to a model id or a team alias | |
| `instructions`, or the Markdown body | Yes | `--caller soloai-recall` on each `soloai recall` call. It marks the run as this agent's, so recall adoption counts the docs the agent opens |

## Requires

| Needs | Without it |
|---|---|
| `soloai` on the agent's `PATH` | The agent cannot run `soloai recall` |

## Settings that change it

| Setting | Team | Member config | Environment | Effect |
|---|---|---|---|---|
| Recall | `sharing.recall.enabled` in `soloai.yaml` | `recallEnabled`, which `soloai recall enable` sets | `SOLOAI_RECALL_DISABLED=1` | When off, pull installs neither soloai's agent nor the team's |
| Namespaces | `agents/<namespace>/`, declared under `resources.agents` in `soloai.yaml` | The role, project and tags this scope selects | | Decide which namespaces are active, and so which agent a member gets |
| Model aliases | `models/aliases.yaml` and `models/<namespace>/aliases.yaml` | | | Map an alias in `model`, such as `strong`, to each tool's model |

The member config is `~/.soloai/projects/<slug>/config.yaml` in a workspace, then `~/.soloai/config.yaml`. The environment wins over the member config, and the member config wins over the team. See [member settings](https://github.com/Tencent/soloai-cli/blob/main/docs/guide/reference.md#member-settings) for the defaults.
