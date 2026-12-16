# Scenario: Uninstall — remove SoloAI from this machine

The user wants to remove SoloAI. **You run the command for them** — they should not
have to type `soloai uninstall` themselves. Everything you say goes in the user's
language (global rule 1); only the commands stay verbatim.

## Step 1 — Confirm scope first (ASK — this is destructive)

Uninstalling removes hooks and synced resources from the machine and cannot be
undone with a single button, so confirm before running anything. Ask ONE question:

*"Do you want to remove SoloAI from **just this AI tool**, or from the **whole
machine** (all tools)?"*

- **Just this tool** → `--agent <tool>` (use the tool this conversation runs in,
  e.g. `claude`). Shared resources are removed only if it is the last tool using
  them.
- **Whole machine** → no `--agent` flag.

Reassure them (in their language): *"This only removes things from your computer.
Your team's repo on the website is untouched — you can rejoin any time with
`/soloai` and the repo URL."*

## Step 2 — Run it (you run it)

Whole machine:

```bash
soloai uninstall
```

Just the current tool (example for Claude Code):

```bash
soloai uninstall --agent claude
```

`soloai uninstall` asks for a confirmation of its own. Let the user answer that
prompt. Only add `--force` (skips the prompt) if the user has already clearly told
you to go ahead without further confirmation:

```bash
soloai uninstall --force
```

## Step 3 — Report the result in the user's language

Tell them what was removed and remind them, in one line, how to come back:
*"Done — SoloAI has been removed from this machine. To rejoin later, run `/soloai`
and give it your team repo URL."*

## Notes

- Do **not** delete the team repo on the Git platform — uninstall never touches it,
  and neither should you.
- If the user only wants to stop auto-sync for one tool but keep SoloAI otherwise,
  that is the `--agent <tool>` form, not a full uninstall.
