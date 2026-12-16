# soloai-package-hint

English | [中文](README.zh-CN.md)

- **Runs**: At session start
- **Input**: The `packages` section of the team's `soloai.yaml`, and what this machine last applied
- **Output**: When the section changed, a request to review it and run `soloai packages`
- **Files**: `HOOK.yaml` holds only `description`. `message.md` is the text of the hint

## When it prints

```mermaid
flowchart TD
    start([Session start]) --> off{SOLOAI_PACKAGE_HINT_DISABLED=1?}
    off -- yes --> none([No hint])
    off -- no --> changed{"packages changed since this machine last ran soloai packages?"}
    changed -- no --> none
    changed -- yes --> hint([message.md])
    classDef out fill:#2f8f4f,stroke:#1f6b39,color:#fff;
    classDef skip fill:#6b6b6b,stroke:#4a4a4a,color:#fff;
    class hint out;
    class none skip;
```

## Replace it

Put only the files you change in `hooks/soloai-package-hint/` at the root of the team repo. Every other file, `HOOK.yaml` included, stays soloai's and keeps getting soloai's updates.

`hooks/soloai-package-hint/message.md`:

```markdown
The team's packages changed ({{ summary }}). List what `soloai packages` installs, and ask the member before you run it.
```

Push the folder. The next `soloai pull` checks your files with soloai's other files and delivers them together. The hint takes no parameters.

## Texts

| File | Variables |
|---|---|
| `message.md` | `{{ summary }}`, such as `2 npm packages and 1 Claude plugin`. It is always English |

| `language` in `soloai.yaml` | The file soloai prints |
|---|---|
| Unset | `message.md` |
| `en` or `zh` | `message.en.md` or `message.zh.md` when the folder has it, else `message.md` |

## What pull refuses

| The replacement | What pull does |
|---|---|
| Misses `message.md`, sets a `with:` key, or sets a `command` | Names the field and keeps soloai's folder |
| Uses a variable other than `summary` | The same |
| Sits in a namespace, such as `hooks/frontend/soloai-package-hint/` | The same. A replacement goes at the root of the team repo |

## Settings that change it

| Setting | Team `soloai.yaml` | Environment | Effect |
|---|---|---|---|
| Packages | `packages` | | A change since this machine last ran `soloai packages` shows the hint |
| The hint | | `SOLOAI_PACKAGE_HINT_DISABLED=1` | Turns the hint off on this machine |
| Language | `language` | | Picks the text variant |

No member config key changes it.
