import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import fse from 'fs-extra';
import { execFileSync } from 'node:child_process';

vi.mock('@soloai/shared/log', () => ({
  log: {
    info: vi.fn(),
    success: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    dim: vi.fn(),
  },
}));

import { SkillsHandler } from '../resources/skills.js';
import { RulesHandler } from '../resources/rules.js';
import { getDataHome, type SoloaiConfig, type LocalConfig } from '../types.js';

/**
 * Regression for self mode: users edit team knowledge directly under
 * <repo>/.soloai/skills (it lives in their own repo), NOT in an AI tool dir like
 * ~/.claude/skills. `soloai push` must scan the active tree's .soloai/{skills,rules}
 * as a source, diffed against the knowledge worktree (origin/<default>), so a
 * hand-placed skill surfaces as "new" instead of "No new or modified resources".
 *
 * These tests exercise the exact scanner input pushCore builds in self mode: a
 * synthetic toolPaths entry pointing at '.soloai/skills' / '.soloai/rules', with
 * baseDir = business repo root (project scope) and localConfig.repo.localPath =
 * the worktree checkout that represents origin/<default>.
 */
describe('self mode: push scans .soloai knowledge dir', () => {
  let tmpDir: string;
  let bizRoot: string; // business repo root (= project scope baseDir)
  let worktreeSoloai: string; // knowledge worktree's .soloai (= localConfig.repo.localPath)
  let teamConfig: SoloaiConfig;
  let localConfig: LocalConfig;

  // Mirrors the synthetic key pushCore injects for self-mode scanning.
  const SELF_KEY = '__soloai_self_knowledge__';

  beforeEach(async () => {
    tmpDir = await fse.mkdtemp(path.join(os.tmpdir(), 'soloai-self-push-'));
    bizRoot = path.join(tmpDir, 'biz');
    // The knowledge worktree checkout of origin/<default>; its .soloai is the diff base.
    worktreeSoloai = path.join(tmpDir, 'biz', '.soloai', 'knowledge-wt', '.soloai');

    await fse.ensureDir(path.join(bizRoot, '.soloai', 'skills'));
    await fse.ensureDir(path.join(bizRoot, '.soloai', 'rules'));
    await fse.ensureDir(path.join(worktreeSoloai, 'skills'));
    await fse.ensureDir(path.join(worktreeSoloai, 'rules'));

    teamConfig = {
      team: 'test',
      description: '',
      repo: 'https://github.com/acme/app.git',
      provider: 'github' as const,
      reviewers: [],
      sharing: { skills: {}, rules: { enforced: [] }, docs: { localDir: '' }, env: { injectShellProfile: true } },
      // Self-mode scan config: the synthetic entry pushCore adds.
      toolPaths: {
        [SELF_KEY]: { skills: '.soloai/skills', rules: '.soloai/rules' },
      },
    };

    localConfig = {
      repo: {
        localPath: worktreeSoloai,
        remote: 'https://github.com/acme/app.git',
        kind: 'self',
        businessRepoRoot: path.join(tmpDir, 'biz', '.soloai', 'knowledge-wt'),
      },
      username: 'alice',
      scope: 'project',
      projectRoot: bizRoot,
      additionalRoles: [],
    };
  });

  afterEach(async () => {
    await fse.remove(tmpDir);
  });

  it('detects a skill hand-placed under .soloai/skills as "new"', async () => {
    // User did: cp -rf ~/.claude/skills/handoff <repo>/.soloai/skills/
    const handoff = path.join(bizRoot, '.soloai', 'skills', 'handoff');
    await fse.ensureDir(handoff);
    await fse.writeFile(path.join(handoff, 'SKILL.md'), '# Handoff\nHand off work between sessions.');

    const items = await new SkillsHandler().scanLocalForPush(teamConfig, localConfig);
    const item = items.find((i) => i.name === 'handoff');
    expect(item).toBeDefined();
    expect(item!.status).toBe('new');
  });

  it('detects an edited skill under .soloai/skills as "modified"', async () => {
    // Base (origin/main) has v1; user edited the copy in the active tree to v2.
    const baseSkill = path.join(worktreeSoloai, 'skills', 'handoff');
    await fse.ensureDir(baseSkill);
    await fse.writeFile(path.join(baseSkill, 'SKILL.md'), '# Handoff v1');

    const activeSkill = path.join(bizRoot, '.soloai', 'skills', 'handoff');
    await fse.ensureDir(activeSkill);
    await fse.writeFile(path.join(activeSkill, 'SKILL.md'), '# Handoff v2');

    const items = await new SkillsHandler().scanLocalForPush(teamConfig, localConfig);
    const item = items.find((i) => i.name === 'handoff');
    expect(item).toBeDefined();
    expect(item!.status).toBe('modified');
  });

  it('does NOT surface a skill already committed to main (identical content)', async () => {
    const content = '# Handoff\nsame';
    const baseSkill = path.join(worktreeSoloai, 'skills', 'handoff');
    await fse.ensureDir(baseSkill);
    await fse.writeFile(path.join(baseSkill, 'SKILL.md'), content);

    const activeSkill = path.join(bizRoot, '.soloai', 'skills', 'handoff');
    await fse.ensureDir(activeSkill);
    await fse.writeFile(path.join(activeSkill, 'SKILL.md'), content);

    const items = await new SkillsHandler().scanLocalForPush(teamConfig, localConfig);
    expect(items.map((i) => i.name)).not.toContain('handoff');
  });

  it('detects a rule hand-placed under .soloai/rules as "new"', async () => {
    await fse.writeFile(
      path.join(bizRoot, '.soloai', 'rules', 'coding-standards.md'),
      '# Coding Standards\nUse tabs.',
    );

    const items = await new RulesHandler().scanLocalForPush(teamConfig, localConfig);
    const item = items.find((i) => i.name === 'coding-standards');
    expect(item).toBeDefined();
    expect(item!.status).toBe('new');
  });

  it('does not push an old copy of a placed rule over a newer team version', async () => {
    // Nothing refreshes .soloai/rules/my-rule.md after it was placed at
    // rules/fe/my-rule.md, so once a teammate edits that file the root copy is
    // an older version nobody edited — not a change to push (#649 review).
    const worktree = path.dirname(worktreeSoloai);
    const run = (args: string[]) => execFileSync('git', args, { cwd: worktree, encoding: 'utf8', env: {
      ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t',
    } });
    const placed = path.join(worktreeSoloai, 'rules', 'fe', 'my-rule.md');
    run(['init', '-q', '-b', 'main']);
    await fse.outputFile(placed, '# Rule as placed\n');
    run(['add', '-A']); run(['commit', '-q', '-m', 'placement merged']);
    await fse.outputFile(placed, '# Rule, improved by a teammate\n');
    run(['add', '-A']); run(['commit', '-q', '-m', 'teammate edit']);
    await fse.writeFile(path.join(bizRoot, '.soloai', 'rules', 'my-rule.md'), '# Rule as placed\n');
    await fse.outputJson(path.join(getDataHome(localConfig), 'state.json'), {
      placedRules: { 'my-rule': 'rules/fe/my-rule.md' },
    });

    const items = await new RulesHandler().scanLocalForPush(teamConfig, localConfig);

    expect(items.map((i) => i.name)).not.toContain('my-rule');
  });

  it('still scans .soloai/rules when enabledAgents is set, as self-mode init always writes it', async () => {
    // The synthetic scan source is not a tool, so the excluded-tool gate must
    // not read it as one outside `enabledAgents` (#649 review).
    await fse.writeFile(path.join(bizRoot, '.soloai', 'rules', 'new-rule.md'), '# New rule\n');

    const items = await new RulesHandler().scanLocalForPush(teamConfig, { ...localConfig, enabledAgents: ['claude'] });

    expect(items.map((i) => i.name)).toContain('new-rule');
  });
});
