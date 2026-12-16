import { afterEach, expect, it, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fse from 'fs-extra';
import { getDispatchCommand, getTeamHookDispatchCommand } from '../builtin-hooks.js';
import { reconcileHooksToAllTools } from '../hooks.js';
import { SoloaiConfigSchema } from '../types.js';

afterEach(() => vi.unstubAllEnvs());

it('removes only the legacy soloai agentSpawn entry from member-edited agents', async () => {
  const home = await fse.mkdtemp(path.join(os.tmpdir(), 'soloai-kiro-migration-'));
  vi.stubEnv('HOME', home);
  const file = path.join(home, '.kiro/agents/reviewer.json');
  const member = { name: 'reviewer', prompt: 'Member changed instructions', hooks: { agentSpawn: [{ command: getDispatchCommand('session-start', 'kiro') }, { command: 'echo personal' }], stop: [{ command: 'echo stop' }] } };
  try {
    await fse.outputJson(file, member);
    const { injectKiroHooks } = await import('../kiro-hooks.js');
    await injectKiroHooks();
    expect(await fse.readJson(file)).toEqual({ ...member, hooks: { agentSpawn: [{ command: 'echo personal' }], stop: [{ command: 'echo stop' }] } });
  } finally { await fse.remove(home); }
});

it('migrates legacy hooks in another registered project before enabling the global hook', async () => {
  const home = await fse.mkdtemp(path.join(os.tmpdir(), 'soloai-kiro-projects-'));
  vi.stubEnv('HOME', home);
  const other = path.join(home, 'project-b');
  const file = path.join(other, '.kiro/agents/reviewer.json');
  try {
    await fse.outputFile(path.join(home, '.soloai/projects/project-b/anchor'), other + '\n');
    await fse.outputJson(file, { name: 'reviewer', prompt: 'Member prompt', hooks: { agentSpawn: [{ command: getDispatchCommand('session-start', 'kiro') }, { command: 'echo personal' }] } });
    await fse.ensureDir(path.join(home, '.kiro'));
    const { injectKiroHooks } = await import('../kiro-hooks.js');
    await injectKiroHooks(path.join(home, 'project-a'));
    expect((await fse.readJson(file)).hooks.agentSpawn).toEqual([{ command: 'echo personal' }]);
  } finally { await fse.remove(home); }
});

it('migrates legacy hooks in the user scope custom agents directory', async () => {
  const home = await fse.mkdtemp(path.join(os.tmpdir(), 'soloai-kiro-user-paths-'));
  vi.stubEnv('HOME', home);
  const repo = path.join(home, '.soloai/team-repo');
  const file = path.join(home, 'custom/kiro-agents/reviewer.json');
  try {
    await fse.outputFile(path.join(repo, 'soloai.yaml'), 'team: t\nrepo: x\ntoolPaths:\n  kiro:\n    agents: custom/kiro-agents\n');
    await fse.outputFile(path.join(home, '.soloai/config.yaml'), `repo:\n  localPath: ${repo}\n  remote: x\n  kind: git\nusername: me\nscope: user\n`);
    await fse.outputJson(file, { name: 'reviewer', prompt: 'Member prompt', hooks: { agentSpawn: [{ command: getDispatchCommand('session-start', 'kiro') }, { command: 'echo personal' }] } });
    await fse.ensureDir(path.join(home, '.kiro'));
    const { injectKiroHooks } = await import('../kiro-hooks.js');
    await injectKiroHooks();
    expect((await fse.readJson(file)).hooks.agentSpawn).toEqual([{ command: 'echo personal' }]);
  } finally { await fse.remove(home); }
});

it('installs Kiro V3 SessionStart independently of custom agents and removes only its own file', async () => {
  const home = await fse.mkdtemp(path.join(os.tmpdir(), 'soloai-kiro-hooks-'));
  vi.stubEnv('HOME', home);
  const file = path.join(home, '.kiro/hooks/soloai.json');
  const paths = SoloaiConfigSchema.parse({ team: 't', repo: 'x' }).toolPaths;
  try {
    await fse.ensureDir(path.join(home, '.kiro'));
    await reconcileHooksToAllTools(paths, home, [], '', { filterAgents: ['kiro'] });
    expect(await fse.pathExists(file)).toBe(true);
    expect(await fse.readJson(file)).toMatchObject({ version: 'v1', hooks: [{ name: 'soloai-session-start', trigger: 'SessionStart', enabled: true, action: { type: 'command', command: expect.stringContaining('--tool kiro') } }] });
    await reconcileHooksToAllTools(paths, home, [], '', { filterAgents: ['kiro'], removeAll: true });
    expect(await fse.pathExists(file)).toBe(false);
    await fse.outputFile(file, '{"version":"v1","hooks":[{"name":"personal"}]}\n');
    const personal = await fse.readFile(file, 'utf8');
    await reconcileHooksToAllTools(paths, home, [], '', { filterAgents: ['kiro'] });
    await reconcileHooksToAllTools(paths, home, [], '', { filterAgents: ['kiro'], removeAll: true });
    expect(await fse.readFile(file, 'utf8')).toBe(personal);
  } finally {
    await fse.remove(home);
  }
});

it('gives Kiro one entry per event the team has hooks on, which runs them through soloai, and removes it with the hooks', async () => {
  const home = await fse.mkdtemp(path.join(os.tmpdir(), 'soloai-kiro-team-'));
  vi.stubEnv('HOME', home);
  const file = path.join(home, '.kiro/hooks/soloai-team.json');
  const manifest = path.join(home, '.soloai/managed-hooks.json');
  const hook = (key: string, event: string, timeout?: number) => ({
    source: 'team' as const, key, event, matcher: 'Bash', command: 'true', description: `[soloai:hook:${key}]`, ...(timeout ? { timeout } : {}),
  });
  try {
    await fse.ensureDir(path.join(home, '.kiro'));
    await reconcileHooksToAllTools({ kiro: {} }, home, [hook('scan', 'PreToolUse', 15), hook('lint', 'PreToolUse', 90), hook('note', 'SessionStart')], manifest);
    expect(await fse.readJson(file)).toEqual({ version: 'v1', hooks: [
      { name: 'soloai-team-PreToolUse', trigger: 'PreToolUse', enabled: true, action: { type: 'command', command: getTeamHookDispatchCommand('PreToolUse', 'kiro') }, timeout: 90 },
      { name: 'soloai-team-SessionStart', trigger: 'SessionStart', enabled: true, action: { type: 'command', command: getTeamHookDispatchCommand('SessionStart', 'kiro') }, timeout: 60 },
    ] });
    await reconcileHooksToAllTools({ kiro: {} }, home, [], manifest);
    expect(await fse.pathExists(file)).toBe(false);
  } finally { await fse.remove(home); }
});
