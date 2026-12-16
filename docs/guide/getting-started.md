# Getting Started

> Part of the [SoloAI CLI Usage Guide](../usage-guide.md).

| What you are doing | Section |
| --- | --- |
| Creating the team repo | [Set up a team](#set-up-a-team) |
| Joining a repo that already exists | [Join a team](#join-a-team) |
| Share a skill, rule, or other agent resource you wrote with the team | [Share with the team](#share-with-the-team) |

### Set up a team

1. Create an empty repository on GitHub, GitLab, GitCode, Codeup, CNB, TGit, or a private Git host. `<team-name>-soloai` is a clear name. Give teammates permission to push branches, and leave the default branch protected. No repo yet? Fork one from [soloai-hub](https://github.com/soloai-hub).
2. Initialize in the project where you use your AI tool.

   In your AI tool:
   ```text
   Install the soloai skill: https://github.com/Tencent/soloai-cli/tree/main/skills/soloai , load the soloai skill, then set up SoloAI for my team from scratch.
   ```
   Or in a terminal:
   ```bash
   cd /path/to/my-workspace
   soloai init https://github.com/your-org/your-repo
   ```
   `init` detects the Git host, signs you in if needed, registers you as a member, and installs a session-start hook in the AI tools it finds. It does not copy the team's resources: they arrive when a tool starts a session, or when you run `soloai pull`.
3. Check it.
   ```bash
   soloai doctor      # every line should pass
   soloai status      # empty right after init
   ```
4. Publish one file so the first pull is not empty. Put a skill in `~/.claude/skills/<name>/SKILL.md` (or a rule in `~/.claude/rules/<name>.md`) and run `soloai push`. Merge the pull request it opens.
5. Send the repo URL to the team.

More management features are in [Distribution mechanism](./distribution.md).

### Join a team

You need the repo URL.

1. Initialize in the project where you use your AI tool.

   In your AI tool:
   ```text
   /soloai Help me join my team's SoloAI, repo URL is https://github.com/your-org/your-repo
   ```
   Or in a terminal:
   ```bash
   cd /path/to/my-workspace
   soloai init https://github.com/your-org/your-repo
   ```
   Add `--scope user` to install into your home directory. Every project on this machine then sees the files. Without that flag, files install into this project.

   Inside a Git repository, init uses the repository root even when run from a subdirectory. If that root already has a workspace config, run init at the root to change it; a plain subfolder cannot hold a separate config, even with `--force`. A nested repository or linked worktree has its own workspace root.
2. Check it.
   ```bash
   soloai doctor
   soloai list        # the team's skills, rules, docs, env, agents, hooks and MCP servers
   ```
3. Open your AI tool in that project or a subdirectory. Session-start sync uses the workspace config and delivers resources at the workspace root. Outside Git, the nearest parent workspace config applies; a nested Git repository does not inherit the outer workspace config.

Day-to-day commands are in the [Member Guide](./member-guide.md). Searching what teammates learned is in [Team Context](./knowledge.md).

### Share with the team

You have a skill, rule, agent, or MCP server that teammates should have.

1. Push it.

   In your AI tool:
   ```text
   /soloai Share my <name> skill with the team
   ```
   Or in a terminal:
   ```bash
   soloai push                       # pick from what it finds under your AI tools
   soloai push --skill ~/.claude/skills/<name>
   ```
   `push` fills in missing `SKILL.md` frontmatter, pushes a branch, and opens a pull request on the team repo.
2. A reviewer on the team repo merges the pull request.
3. The next session on a teammate's machine pulls it. `soloai list skills --source repo` shows it before that session.

The pull request is merged, and `soloai list skills --source repo` shows the skill.

Roles and namespaces are in [Distribution mechanism](./distribution.md). The format of each resource is in [Core Harness](./sharing.md).

### If a command fails

Run `soloai doctor`. It names a missing hook, a tool it did not detect, or a token that is not set, and prints a fix. Other cases are in [Uninstall & FAQ](./faq.md).

## Where to go next

| Next | Read |
| --- | --- |
| Talk with `/soloai` | [soloai skill](./skill.md) |
| More management features | [Distribution mechanism](./distribution.md) |
| How to write skills, rules, and the rest | [Core Harness](./sharing.md) |
| After you have joined | [Member Guide](./member-guide.md) |
