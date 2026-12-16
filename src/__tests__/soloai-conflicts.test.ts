import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  conflictKey,
  hashPath,
  hashString,
  loadConflictsFile,
  loadPendingConflicts,
  recordConflictResolution,
  resetConflictResolutions,
  resolveConflicts,
  setConflictPolicy,
  supportsBothChoice,
  type ConflictCandidate,
} from '../conflicts/index.js';
import {
  detectLegacyTeamaiInstallation,
  syncAttachedTeamSources,
} from '../team-compat.js';
import { DEFAULT_TOOL_PATHS, LocalConfigSchema, SoloaiConfigSchema } from '../types.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('SoloAI conflict resolver', () => {
  it('defaults policy to ask, records pending conflicts in non-interactive mode, and preserves personal safely', async () => {
    const dataHome = await makeTempDir('soloai-conflicts-home-');
    const candidates: ConflictCandidate[] = [
      {
        type: 'skill',
        name: 'code-review',
        teamSource: 'company',
        personalHash: 'aaaa1111aaaa1111',
        teamHash: 'bbbb2222bbbb2222',
        personalPath: '/personal/skills/code-review',
        teamPath: '/team/skills/code-review',
        personalPreview: 'Personal review checklist',
        teamPreview: 'Company review checklist',
      },
      {
        type: 'mcp',
        name: 'jira',
        teamSource: 'company',
        personalHash: 'cccc3333cccc3333',
        teamHash: 'dddd4444dddd4444',
        personalPath: '/personal/mcp/mcp.yaml',
        teamPath: '/team/mcp/mcp.yaml',
        personalPreview: '{"command":"my-jira"}',
        teamPreview: '{"command":"corp-jira"}',
      },
    ];

    const res = await resolveConflicts(candidates, {
      dataHome,
      interactive: false,
    });

    expect(res.policy).toBe('ask');
    expect(res.pending).toHaveLength(2);
    expect(res.decisions.get('skill:code-review')?.choice).toBe('personal');
    expect(res.decisions.get('skill:code-review')?.source).toBe('pending-fallback');
    expect(res.decisions.get('mcp:jira')?.choice).toBe('personal');

    const pendingFile = await loadPendingConflicts(dataHome);
    expect(pendingFile.items).toHaveLength(2);
    expect(pendingFile.items[0]?.supportsBoth).toBe(true);
    expect(pendingFile.items[1]?.supportsBoth).toBe(false);
  });

  it('prompts interactively under ask policy, caches hash fingerprints, and re-prompts when upstream changes', async () => {
    const dataHome = await makeTempDir('soloai-conflicts-prompt-');
    const candidate: ConflictCandidate = {
      type: 'skill',
      name: 'deploy',
      teamSource: 'corp',
      personalHash: 'p111',
      teamHash: 't111',
      personalPath: '/p/deploy',
      teamPath: '/t/deploy',
      personalPreview: 'my deploy',
      teamPreview: 'corp deploy',
    };

    let prompts = 0;
    const first = await resolveConflicts([candidate], {
      dataHome,
      interactive: true,
      promptChoice: async () => {
        prompts += 1;
        return 'both';
      },
    });
    expect(prompts).toBe(1);
    expect(first.decisions.get('skill:deploy')?.choice).toBe('both');
    expect(first.pending).toHaveLength(0);

    // Second run with unchanged hashes: reuses cached resolution without prompting
    const second = await resolveConflicts([candidate], {
      dataHome,
      interactive: true,
      promptChoice: async () => {
        prompts += 1;
        return 'personal';
      },
    });
    expect(prompts).toBe(1);
    expect(second.decisions.get('skill:deploy')?.choice).toBe('both');
    expect(second.decisions.get('skill:deploy')?.source).toBe('cached');

    // Third run with updated team hash: stale -> re-prompts!
    const third = await resolveConflicts([{ ...candidate, teamHash: 't222' }], {
      dataHome,
      interactive: true,
      promptChoice: async (_cand, reason) => {
        prompts += 1;
        expect(reason).toBe('team-changed');
        return 'team';
      },
    });
    expect(prompts).toBe(2);
    expect(third.decisions.get('skill:deploy')?.choice).toBe('team');
    expect(third.decisions.get('skill:deploy')?.source).toBe('prompt');

    const saved = await loadConflictsFile(dataHome);
    expect(saved.resolutions['skill:deploy']?.choice).toBe('team');
    expect(saved.resolutions['skill:deploy']?.teamHash).toBe('t222');
  });

  it('respects personal and team auto policies and supports policy/reset store helpers', async () => {
    const dataHome = await makeTempDir('soloai-conflicts-policy-');
    await setConflictPolicy('team', dataHome);

    const candidate: ConflictCandidate = {
      type: 'rule',
      name: 'style',
      teamSource: 'corp',
      personalHash: 'p1',
      teamHash: 't1',
      personalPath: '/p/style.md',
      teamPath: '/t/style.md',
      personalPreview: 'p',
      teamPreview: 't',
    };

    const res = await resolveConflicts([candidate], { dataHome, interactive: false });
    expect(res.policy).toBe('team');
    expect(res.decisions.get('rule:style')?.choice).toBe('team');
    expect(res.decisions.get('rule:style')?.source).toBe('policy');
    expect(res.pending).toHaveLength(0);

    const removed = await resetConflictResolutions('rule:style', dataHome);
    expect(removed).toBe(1);
    const reloaded = await loadConflictsFile(dataHome);
    expect(reloaded.resolutions['rule:style']).toBeUndefined();
  });

  it('treats identical hashes as non-conflicts and checks supportsBothChoice accurately', async () => {
    const dataHome = await makeTempDir('soloai-conflicts-same-');
    expect(supportsBothChoice('skill')).toBe(true);
    expect(supportsBothChoice('rule')).toBe(true);
    expect(supportsBothChoice('agent')).toBe(true);
    expect(supportsBothChoice('mcp')).toBe(false);
    expect(supportsBothChoice('env')).toBe(false);

    const res = await resolveConflicts([
      {
        type: 'rule',
        name: 'same',
        teamSource: 'corp',
        personalHash: 'abc123',
        teamHash: 'abc123',
        personalPath: '/p',
        teamPath: '/t',
        personalPreview: 'x',
        teamPreview: 'x',
      },
    ], { dataHome, interactive: false });
    expect(res.pending).toHaveLength(0);
    expect(res.decisions.get(conflictKey('rule', 'same'))?.choice).toBe('personal');
  });

  it('computes deterministic hashes for files and directories', async () => {
    const dir = await makeTempDir('soloai-hash-');
    await writeFile(path.join(dir, 'a.md'), 'hello\n');
    await writeFile(path.join(dir, 'b.md'), 'world\n');
    const h1 = await hashPath(dir);
    const h2 = await hashPath(dir);
    expect(h1).toBe(h2);
    expect(hashString('a\r\nb')).toBe(hashString('a\nb'));
  });
});

describe('SoloAI TeamAI compatibility & overlay sync', () => {
  it('syncs read-only TeamAI repo with roles, resolves conflicts with both/team/personal, injects culture.md, and cleans up on disable', async () => {
    const fakeHome = await makeTempDir('soloai-e2e-home-');
    const prevHome = process.env.HOME;
    process.env.HOME = fakeHome;

    try {
      const dataHome = path.join(fakeHome, '.soloai');
      const personalRepo = path.join(dataHome, 'repo');
      const teamRepo = path.join(fakeHome, 'company-teamai-repo');
      const claudeDir = path.join(fakeHome, '.claude');
      await mkdir(claudeDir, { recursive: true });

      // 1. Populate personal store
      await mkdir(path.join(personalRepo, 'skills', 'code-review'), { recursive: true });
      await writeFile(
        path.join(personalRepo, 'skills', 'code-review', 'SKILL.md'),
        '---\nname: code-review\n---\n# My Personal Code Review\n',
      );
      await mkdir(path.join(personalRepo, 'rules'), { recursive: true });
      await writeFile(path.join(personalRepo, 'rules', 'security.md'), '# Personal Security Rule\n');

      // 2. Populate company TeamAI repo (with teamai.yaml, roles manifest, overlapping + unique resources, culture.md)
      await mkdir(path.join(teamRepo, 'manifest'), { recursive: true });
      await writeFile(path.join(teamRepo, 'teamai.yaml'), 'team: acme\ndescription: Acme Team\n');
      await writeFile(
        path.join(teamRepo, 'manifest', 'roles.yaml'),
        'roles:\n  - id: backend\n    description: Backend\n    skills: [backend]\n    knowledge: [backend]\n',
      );
      await mkdir(path.join(teamRepo, 'skills', 'code-review'), { recursive: true });
      await writeFile(
        path.join(teamRepo, 'skills', 'code-review', 'SKILL.md'),
        '---\nname: code-review\n---\n# Acme Team Code Review\n',
      );
      await mkdir(path.join(teamRepo, 'skills', 'backend', 'k8s-debug'), { recursive: true });
      await writeFile(
        path.join(teamRepo, 'skills', 'backend', 'k8s-debug', 'SKILL.md'),
        '---\nname: k8s-debug\n---\n# Acme Backend K8s Debug\n',
      );
      await mkdir(path.join(teamRepo, 'rules'), { recursive: true });
      await writeFile(path.join(teamRepo, 'rules', 'security.md'), '# Acme Security Policy\n');
      await writeFile(path.join(teamRepo, 'culture.md'), 'Always write tests before shipping.\n');

      const localConfig = LocalConfigSchema.parse({
        username: 'alice',
        provider: 'github',
        scope: 'user',
        conflictPolicy: 'ask',
        repo: {
          kind: 'local',
          remote: '',
          localPath: personalRepo,
        },
        ai: { tool: 'claude', tools: ['claude'] },
        teamSources: [
          {
            name: 'acme',
            repo: teamRepo,
            localPath: teamRepo,
            kind: 'linked-local',
            role: 'backend',
            enabled: true,
            includeCulture: true,
            readOnly: true,
          },
        ],
      });
      const teamConfig = SoloaiConfigSchema.parse({
        team: 'personal',
        toolPaths: DEFAULT_TOOL_PATHS,
      });

      // Step A: Non-interactive sync -> unique team skill + culture delivered; 2 conflicts marked pending
      const first = await syncAttachedTeamSources(localConfig, teamConfig, {
        interactive: false,
        silent: true,
      });
      expect(first.sourcesSynced).toBe(1);
      expect(first.conflictsDetected).toBe(2);
      expect(first.pendingConflicts).toHaveLength(2);

      // Unique role-namespaced team skill delivered to ~/.claude/skills/k8s-debug
      const k8sSkill = await readFile(path.join(claudeDir, 'skills', 'k8s-debug', 'SKILL.md'), 'utf-8');
      expect(k8sSkill).toContain('Acme Backend K8s Debug');

      // Team culture.md injected as bounded block in ~/.claude/CLAUDE.md
      const claudeMd = await readFile(path.join(claudeDir, 'CLAUDE.md'), 'utf-8');
      expect(claudeMd).toContain('<!-- [soloai:team:acme:culture:start] -->');
      expect(claudeMd).toContain('Always write tests before shipping.');

      // Step B: Resolve skill:code-review -> both, rule:security -> team
      const skillConflict = first.pendingConflicts.find((c) => c.key === 'skill:code-review')!;
      const ruleConflict = first.pendingConflicts.find((c) => c.key === 'rule:security')!;
      await recordConflictResolution(
        'skill:code-review',
        {
          choice: 'both',
          teamSource: 'acme',
          personalHash: skillConflict.personalHash,
          teamHash: skillConflict.teamHash,
        },
        dataHome,
      );
      await recordConflictResolution(
        'rule:security',
        {
          choice: 'team',
          teamSource: 'acme',
          personalHash: ruleConflict.personalHash,
          teamHash: ruleConflict.teamHash,
        },
        dataHome,
      );

      const second = await syncAttachedTeamSources(localConfig, teamConfig, {
        interactive: false,
        silent: true,
      });
      expect(second.pendingConflicts).toHaveLength(0);

      // Both skill copy delivered as acme-code-review with updated frontmatter
      const bothSkill = await readFile(path.join(claudeDir, 'skills', 'acme-code-review', 'SKILL.md'), 'utf-8');
      expect(bothSkill).toContain('name: acme-code-review');
      expect(bothSkill).toContain('Acme Team Code Review');

      // Team rule delivered cleanly
      const teamRule = await readFile(path.join(claudeDir, 'rules', 'security.md'), 'utf-8');
      expect(teamRule).toContain('Acme Security Policy');

      // Personal store itself was NEVER mutated
      const untouchedPersonalRule = await readFile(path.join(personalRepo, 'rules', 'security.md'), 'utf-8');
      expect(untouchedPersonalRule).toContain('Personal Security Rule');

      // Step C: Disable team source -> all delivered team copies & culture block removed cleanly
      localConfig.teamSources![0]!.enabled = false;
      await syncAttachedTeamSources(localConfig, teamConfig, { interactive: false, silent: true });

      await expect(readFile(path.join(claudeDir, 'skills', 'k8s-debug', 'SKILL.md'), 'utf-8')).rejects.toThrow();
      await expect(readFile(path.join(claudeDir, 'skills', 'acme-code-review', 'SKILL.md'), 'utf-8')).rejects.toThrow();
      const cleanedClaudeMd = await readFile(path.join(claudeDir, 'CLAUDE.md'), 'utf-8');
      expect(cleanedClaudeMd).not.toContain('<!-- [soloai:team:acme:culture:start] -->');

      // Step D: Native ~/.teamai coexistence detection (read-only)
      const legacyHome = path.join(fakeHome, '.teamai');
      const legacyRepo = path.join(legacyHome, 'repo');
      await mkdir(legacyRepo, { recursive: true });
      await writeFile(
        path.join(legacyHome, 'config.yaml'),
        `username: alice\nrole: backend\nrepo:\n  url: https://github.com/acme/teamai\n  localPath: ${legacyRepo}\n`,
      );
      const detected = await detectLegacyTeamaiInstallation();
      expect(detected.exists).toBe(true);
      expect(detected.repoPath).toBe(legacyRepo);
      expect(detected.role).toBe('backend');
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
    }
  });
});
