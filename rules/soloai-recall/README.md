# soloai-recall

English | [中文](README.zh-CN.md)

The rule and the instruction blocks that tell an AI tool to search the team knowledge base before a task.

## Where pull writes each file

```mermaid
flowchart TD
    pull([soloai pull, for each tool]) --> on{Recall on?}
    on -- no --> gone([Writes nothing, and removes the copies it wrote])
    on -- yes --> src["The team's files when pull accepts the team repo's rules/soloai-recall/, else soloai's"]
    src --> rule{language: en?}
    rule -- yes --> r1["RULE.en.md, as the tool's rules/soloai-recall"]
    rule -- no --> r2["RULE.md, as the tool's rules/soloai-recall"]
    src --> sub{The tool has the soloai-recall subagent?}
    sub -- yes --> b1["block.md, or block.en.md with language: en"]
    sub -- no --> b2["block-direct.md, or block-direct.en.md with language: en when it exists"]
    b1 & b2 --> hook{The tool takes instructions from a session-start hook?}
    hook -- yes --> h1([The session-start hook adds the block])
    hook -- no --> h2([The block goes in the tool's instruction file])
    classDef file fill:#3b6ea5,stroke:#2b5079,color:#fff;
    classDef out fill:#2f8f4f,stroke:#1f6b39,color:#fff;
    classDef skip fill:#6b6b6b,stroke:#4a4a4a,color:#fff;
    class r1,r2,b1,b2 file;
    class h1,h2 out;
    class gone skip;
```

| File | Pull writes it |
|---|---|
| `RULE*.md` | To each tool's rules directory, as `soloai-recall<ext>` |
| `block*.md` | Into the instruction file, between the block markers and a `DO NOT EDIT` line |
| `README*.md` | Never |

Pull turns CRLF into LF and drops one trailing newline. The files hold no template variables.

## Replace it

Put only the files you change in `rules/soloai-recall/` at the root of the team repo. Every other file stays soloai's and keeps getting soloai's updates:

```bash
mkdir -p rules/soloai-recall
cp "$(npm root -g)/soloai-cli/rules/soloai-recall/RULE.md" rules/soloai-recall/
```

Then add your own text to it, such as a skip condition:

```markdown
## Skip for generated code

A change under `gen/` needs no team knowledge.
```

Your `RULE.md` replaces every language of the rule: with `language: en`, members read it instead of soloai's `RULE.en.md`. Copy `RULE.en.md` too, and change it the same way, to keep an English rule of your own.

Push the folder. The next `soloai pull` gives every member the team's files over soloai's. `soloai push` never publishes the rule.

## What a replacement keeps

| File | Must | Why |
|---|---|---|
| `RULE.md`, `block.md`, `block-direct.md` | Exist when the folder has a language of it | A language you write replaces soloai's base file too, and a missing language file falls back to the team's base file, never to soloai's |
| Every `RULE*.md` | Contain `Nothing was searched:` and `Recall skips the older index` | Recall prints those lines, and the rule tells the agent what to do with them |
| Every `block-direct*.md` | Contain `Nothing was searched:` | The same |
| Every file | Name no `${SOLOAI_RULE_DIR}` | Pull delivers only the files above, as text. Put an example in the file itself |

Pull checks the folder your files and soloai's make together. When it breaks one of these, pull names the file and keeps soloai's folder. A file soloai's folder does not have replaces nothing: pull warns, names it, and leaves it out, and `soloai review --branch` fails it.

## Settings that change it

| Setting | Team `soloai.yaml` | Member config | Environment | Effect |
|---|---|---|---|---|
| Recall | `sharing.recall.enabled` | `recallEnabled`, which `soloai recall enable` sets | `SOLOAI_RECALL_DISABLED=1` | When off, pull writes neither the rule nor the blocks |
| Language | `language` | | | `en` picks the `.en.md` files |

The member config is `~/.soloai/projects/<slug>/config.yaml` in a workspace, then `~/.soloai/config.yaml`. The environment wins over the member config, and the member config wins over the team. See [member settings](https://github.com/Tencent/soloai-cli/blob/main/docs/guide/reference.md#member-settings) for the defaults.
