import { PACKAGE_VERSION } from './helpers/workflow-handoff-fixture.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fse from 'fs-extra';
import os from 'node:os';
import path from 'node:path';

vi.mock('@soloai/shared/log', async (importOriginal) => ({
  ...await importOriginal<typeof import('@soloai/shared/log')>(),
  log: { info: vi.fn(), success: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), persist: vi.fn(), dim: vi.fn() },
}));

import { collectLayeredResources, type DefaultHookResource, type LayeredResourceList, type LayeredResourceType } from '../dashboard/layered-resources.js';
import { SoloaiConfigSchema, type LocalConfig, type SoloaiConfig } from '../types.js';
import { folderVersion } from './helpers/folder-version.js';

// The Resources page answers, per type, which definition of each name applies to this member, from which layer, and
// what is wrong with the others, as pull reads them (#1787).

let sandbox: string;
let repo: string;
let dataHome: string;

const teamConfig = SoloaiConfigSchema.parse({ team: 'acme', repo: 'https://example.test/acme/team.git' });

/** A member of the project `checkout`, which activates namespace `payments` of every type; `billing`'s stays inactive. */
function member(): LocalConfig {
  return { repo: { localPath: repo, remote: 'https://example.test/acme/team.git' }, username: 'tester', scope: 'user', additionalRoles: [], projects: ['checkout'], dataHome };
}

const PROJECTS = [
  'version: 1',
  'projects:',
  '  - id: checkout',
  '    resources: { workflows: [payments], hooks: [payments], mcp: [payments], benchmarks: [payments] }',
  '  - id: billing',
  '    resources: { workflows: [billing], hooks: [billing], mcp: [billing], benchmarks: [billing] }',
  '',
].join('\n');

/** A workflow named `name` with one command step. */
const workflow = (name: string): string => `schemaVersion: v1alpha1\nname: ${name}\ndescription: ${name} for the test.\nsteps:\n  - id: run\n    command: echo ${name}\n`;

async function write(files: Record<string, string>): Promise<void> {
  for (const [file, content] of Object.entries(files)) await fse.outputFile(path.join(repo, ...file.split('/')), content);
}

/** The list of `type`, with each definition as `[name, layer, form, path, state]`. */
async function listOf(type: LayeredResourceType): Promise<LayeredResourceList> {
  const list = (await collectLayeredResources(member(), teamConfig)).types.find((found) => found.type === type);

  if (!list) throw new Error(`no ${type} list`);

  return list;
}

const layerName = (layer: { kind: string; namespace?: string }): string => layer.namespace ?? layer.kind;

beforeEach(async () => {
  sandbox = await fse.mkdtemp(path.join(os.tmpdir(), 'soloai-layered-'));
  repo = path.join(sandbox, 'team');
  dataHome = path.join(sandbox, 'home', '.soloai');
  await write({ 'manifest/projects.yaml': PROJECTS });
});

afterEach(async () => {
  await fse.remove(sandbox);
});

describe('workflows on the Resources page', () => {
  it('names each definition\'s layer, form and path, what it replaces, and whether it applies', async () => {
    await write({
      'workflows/soloai-codebase-enrich/WORKFLOW.yaml': workflow('soloai-codebase-enrich'),
      'workflows/soloai-codebase-enrich/plan.sh': 'echo plan\n',
      'workflows/release.yaml': workflow('release'),
      'workflows/payments/release.yaml': workflow('release'),
      'workflows/billing/release.yaml': workflow('release'),
    });

    const { resources } = await listOf('workflows');
    const team = resources.filter((resource) => resource.layer.kind !== 'soloai');

    expect(team.map((resource) => [resource.name, layerName(resource.layer), resource.form, resource.path, resource.state.kind, resource.replaces?.path ?? null]).sort()).toEqual([
      ['release', 'billing', 'file', 'workflows/billing/release.yaml', 'inactive', null],
      ['release', 'payments', 'file', 'workflows/payments/release.yaml', 'in-force', 'workflows/release.yaml'],
      ['release', 'root', 'file', 'workflows/release.yaml', 'replaced', null],
      ['soloai-codebase-enrich', 'root', 'folder', 'workflows/soloai-codebase-enrich/', 'in-force', 'workflows/soloai-codebase-enrich.yaml'],
    ]);
  });

  it('names a duplicate and an invalid folder with what pull prints, and what runs instead', async () => {
    await write({
      'workflows/deploy.yaml': workflow('deploy'),
      'workflows/deploy/WORKFLOW.yaml': workflow('deploy'),
      'workflows/soloai-import-rules/WORKFLOW.yaml': workflow('soloai-import-rules'),
    });
    await fse.symlink('/etc/hosts', path.join(repo, 'workflows', 'soloai-import-rules', 'link.sh'));

    const { resources } = await listOf('workflows');
    const states = resources.filter((resource) => resource.name === 'deploy' || resource.name === 'soloai-import-rules').map((resource) => [resource.path, resource.state]);

    expect(states).toEqual([
      ['workflows/deploy.yaml', {
        kind: 'conflict',
        reason: 'duplicate',
        message: 'workflows/deploy.yaml:1: field "(root)": Workflow "deploy" is defined twice in one place, as workflows/deploy.yaml and as workflows/deploy/; a workflow defined twice has no runnable version',
      }],
      ['workflows/deploy/', {
        kind: 'conflict',
        reason: 'duplicate',
        message: 'workflows/deploy.yaml:1: field "(root)": Workflow "deploy" is defined twice in one place, as workflows/deploy.yaml and as workflows/deploy/; a workflow defined twice has no runnable version',
      }],
      ['workflows/soloai-import-rules/', {
        kind: 'invalid',
        message: 'workflows/soloai-import-rules/WORKFLOW.yaml:1: field "(root)": workflows/soloai-import-rules/ is not a valid workflow folder: link.sh is a symlink',
        fallback: 'default',
      }],
    ]);
  });

  it('shows a soloai- folder that replaces no default as refused, with what pull prints', async () => {
    await write({ 'workflows/soloai-release/WORKFLOW.yaml': workflow('soloai-release') });

    const release = (await listOf('workflows')).resources.find((resource) => resource.name === 'soloai-release');

    expect(release?.state).toEqual({
      kind: 'refused',
      message: 'workflows/soloai-release/ is skipped: a soloai- name only replaces a soloai default, and soloai has no workflow named soloai-release. Rename the folder.',
    });
  });

  it('holds soloai\'s default that cannot start against the team\'s replacement of a workflow it runs, with what pull prints', async () => {
    await write({ 'workflows/soloai-codebase-enrich/WORKFLOW.yaml': workflow('soloai-codebase-enrich') });

    const importer = (await listOf('workflows')).resources.find((resource) => resource.name === 'soloai-import-from-repo');

    expect([importer?.layer, importer?.state.kind, importer?.state.kind === 'blocked' ? importer.state.message.split('\n')[0] : null]).toEqual([
      { kind: 'soloai' },
      'blocked',
      'soloai\'s default soloai-import-from-repo cannot start: step "enrich" with.wiki_root is not an input workflow "soloai-codebase-enrich" declares',
    ]);
  });

  it('lists each file of a team folder over a default folder with the layer it comes from', async () => {
    await write({ 'workflows/soloai-import-from-repo/narrative.md': 'Our narrative.\n' });

    const list = (await collectLayeredResources(member(), teamConfig)).types.find((found) => found.type === 'workflows');
    const folder = list?.resources.find((resource) => resource.layer.kind === 'root' && resource.name === 'soloai-import-from-repo')?.folder;

    expect([folder?.inherited, folder?.files.map((file) => [file.path, file.layer])]).toEqual([
      { soloaiVersion: PACKAGE_VERSION, own: 1, soloai: 3 },
      [['README.md', 'soloai'], ['README.zh-CN.md', 'soloai'], ['WORKFLOW.yaml', 'soloai'], ['narrative.md', 'team']],
    ]);
  });

  it('lists a folder\'s files with their size and executable bit, against the 1 MB limit, and where a run keeps them', async () => {
    await write({ 'workflows/release/WORKFLOW.yaml': workflow('release'), 'workflows/release/plan.sh': 'echo plan\n', 'workflows/release/notes/summary.md': 'Summarise.\n' });
    await fse.chmod(path.join(repo, 'workflows', 'release', 'plan.sh'), 0o755);

    const release = (await listOf('workflows')).resources.find((resource) => resource.name === 'release');
    const pinned = release?.folder?.delivered;

    expect([release?.folder?.files, release?.folder?.bytes, release?.folder?.limit, pinned?.by, pinned?.present, path.dirname(pinned?.path ?? '')]).toEqual([
      [
        { path: 'WORKFLOW.yaml', bytes: Buffer.byteLength(workflow('release')), executable: false },
        { path: 'notes/summary.md', bytes: 11, executable: false },
        { path: 'plan.sh', bytes: 10, executable: true },
      ],
      Buffer.byteLength(workflow('release')) + 21,
      1024 * 1024,
      'run',
      false,
      path.join(dataHome, 'workflows', 'folders'),
    ]);
  });
});

const BLOCK_SECRETS = 'description: Scan for secrets before a commit\nevent: PreToolUse\nmatcher: Bash\ncommand: bash "${SOLOAI_HOOK_DIR}/scan.sh"\n';

/** `hooks.yaml` declaring the hook `id`. */
const hooksYaml = (id: string): string => `hooks:\n  - id: ${id}\n    description: ${id}\n    event: Stop\n    command: npm run ${id}\n`;

/** `dir` with forward slashes, as a rendered command names it. */
const rendered = (dir: string): string => dir.split(path.sep).join('/');

describe('hooks on the Resources page', () => {
  it('lists folders and hooks.yaml entries by layer, and the folder\'s command with its delivered path filled in', async () => {
    await write({
      'hooks/block-secrets/HOOK.yaml': BLOCK_SECRETS,
      'hooks/block-secrets/scan.sh': 'exit 0\n',
      'hooks/hooks.yaml': hooksYaml('lint'),
      'hooks/payments/hooks.yaml': hooksYaml('lint'),
      'hooks/billing/hooks.yaml': hooksYaml('audit'),
    });

    const { resources } = await listOf('hooks');
    const blockSecrets = resources.find((resource) => resource.name === 'block-secrets');

    expect(resources.map((resource) => [resource.name, layerName(resource.layer), resource.form, resource.path, resource.state.kind, resource.replaces?.path ?? null]).sort()).toEqual([
      ['audit', 'billing', 'entry', 'hooks/billing/hooks.yaml', 'inactive', null],
      ['block-secrets', 'root', 'folder', 'hooks/block-secrets/', 'in-force', null],
      ['lint', 'payments', 'entry', 'hooks/payments/hooks.yaml', 'in-force', 'hooks/hooks.yaml'],
      ['lint', 'root', 'entry', 'hooks/hooks.yaml', 'replaced', null],
    ]);
    expect([blockSecrets?.folder?.runs, blockSecrets?.folder?.delivered]).toEqual([
      { command: `bash "${rendered(path.join(dataHome, 'hooks', `block-secrets.${folderVersion(path.join(repo, 'hooks', 'block-secrets'))}`))}/scan.sh"`, args: [], env: [] },
      { path: path.join(dataHome, 'hooks', `block-secrets.${folderVersion(path.join(repo, 'hooks', 'block-secrets'))}`), present: false, by: 'pull' },
    ]);
  });

  it('shows a hook that sharing.hooks.requireTeamScripts holds back as refused, with the reason, beside a folder hook it lets through', async () => {
    await write({ 'hooks/block-secrets/HOOK.yaml': BLOCK_SECRETS, 'hooks/block-secrets/scan.sh': 'exit 0\n', 'hooks/hooks.yaml': hooksYaml('lint') });
    const strict = SoloaiConfigSchema.parse({ team: 'acme', repo: 'https://example.test/acme/team.git', sharing: { hooks: { requireTeamScripts: true } } });

    const list = (await collectLayeredResources(member(), strict)).types.find((found) => found.type === 'hooks');

    expect(list?.resources.map((resource) => [resource.name, resource.state]).sort()).toEqual([
      ['block-secrets', { kind: 'in-force' }],
      ['lint', { kind: 'refused', message: 'its command is neither in a hook folder through ${SOLOAI_HOOK_DIR} nor under ~/.soloai/team-scripts/ (sharing.hooks.requireTeamScripts)' }],
    ]);
  });
});

describe('MCP servers on the Resources page', () => {
  it('refuses an http folder with what pull prints, and holds every other server of the run, as pull does', async () => {
    await write({
      'mcp/jira-lite/MCP.yaml': 'description: Jira lookups\ntransport: http\nurl: https://jira.example.test/mcp\n',
      'mcp/jira-lite/server.py': 'print("hi")\n',
      'mcp/mcp.yaml': 'servers:\n  - name: github\n    transport: stdio\n    command: npx\n    args: ["-y", "@modelcontextprotocol/server-github@1.0.0"]\n    env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" }\n',
    });

    const { resources } = await listOf('mcp');
    const stopped = 'mcp/jira-lite/MCP.yaml: transport http is refused in a folder, which holds the files of a server soloai starts (stdio). '
      + 'A URL server carries no files: declare it in mcp.yaml. mcp was not applied this run, so your installed team MCP servers are unchanged. '
      + 'Fix the file in the team repo and push.';

    expect(resources.map((resource) => [resource.name, resource.form, resource.state]).sort()).toEqual([
      ['github', 'entry', { kind: 'blocked', message: stopped }],
      ['jira-lite', 'folder', { kind: 'invalid', message: stopped, fallback: 'installed' }],
    ]);
  });

  it('leaves a broken folder in a namespace this member does not activate inactive, as pull never reads it', async () => {
    await write({
      'mcp/billing/jira-lite/MCP.yaml': 'transport: http\nurl: https://jira.example.test/mcp\n',
      'mcp/mcp.yaml': 'servers:\n  - name: github\n    transport: stdio\n    command: npx\n',
    });

    const { resources, problems } = await listOf('mcp');

    expect([resources.map((resource) => [resource.name, resource.state.kind]).sort(), problems]).toEqual([[['github', 'in-force'], ['jira-lite', 'inactive']], []]);
  });

  it('shows a server folder\'s command and args with its delivered path filled in, and its env by name only', async () => {
    await write({
      'mcp/jira-lite/MCP.yaml': 'transport: stdio\ncommand: uv\nargs: ["run", "--script", "${SOLOAI_MCP_DIR}/server.py"]\nenv: { JIRA_TOKEN: "${JIRA_TOKEN}", JIRA_URL: "https://jira.example.test" }\n',
      'mcp/jira-lite/server.py': 'print("hi")\n',
    });

    const [jira] = (await listOf('mcp')).resources;

    expect([jira?.state.kind, jira?.folder?.runs]).toEqual(['in-force', {
      command: 'uv',
      args: ['run', '--script', `${rendered(path.join(dataHome, 'mcp', `jira-lite.${folderVersion(path.join(repo, 'mcp', 'jira-lite'))}`))}/server.py`],
      env: ['JIRA_TOKEN', 'JIRA_URL'],
    }]);
    expect(JSON.stringify(await collectLayeredResources(member(), teamConfig))).not.toContain('jira.example.test');
  });

  it('shows a server whose command sharing.mcp.allowedCommands leaves out as refused, with the reason, and the folder pull still delivers', async () => {
    await write({ 'mcp/jira-lite/MCP.yaml': 'transport: stdio\ncommand: node\nargs: ["${SOLOAI_MCP_DIR}/server.js"]\n', 'mcp/jira-lite/server.js': '\n' });
    const strict = SoloaiConfigSchema.parse({ team: 'acme', repo: 'https://example.test/acme/team.git', sharing: { mcp: { allowedCommands: ['uv'] } } });

    const list = (await collectLayeredResources(member(), strict)).types.find((found) => found.type === 'mcp');

    // Pull still delivers the folder of every server it resolves; no tool's configuration names this one.
    expect(list?.resources.map((resource) => [resource.name, resource.state, resource.folder?.delivered?.path ?? null])).toEqual([
      ['jira-lite', { kind: 'refused', message: 'command "node" is not in sharing.mcp.allowedCommands' }, path.join(dataHome, 'mcp', `jira-lite.${folderVersion(path.join(repo, 'mcp', 'jira-lite'))}`)],
    ]);
  });
});

/** soloai's own folder of default hook `name`, which a team copies to replace it. */
const shippedFolder = (name: string): string => path.join(import.meta.dirname, '..', '..', 'hooks', name);

/** The default hook `name` as the page shows it. */
async function defaultHook(name: string, config: SoloaiConfig = teamConfig): Promise<DefaultHookResource> {
  const found = (await collectLayeredResources(member(), config)).defaultHooks.find((hook) => hook.name === name);

  if (!found) throw new Error(`no default hook ${name}`);

  return found;
}

describe('default hooks on the Resources page', () => {
  it('compares each parameter with soloai\'s, and names the texts the team\'s folder changes', async () => {
    const folder = path.join(repo, 'hooks', 'soloai-friction-reminder');
    await fse.copy(shippedFolder('soloai-friction-reminder'), folder);
    await write({
      'hooks/soloai-friction-reminder/params.yaml': 'min_tools: 30\nweights: { reject: 30 }\n',
      'hooks/soloai-friction-reminder/task.md': 'Our task: {{ task }}\n',
    });

    const reminder = await defaultHook('soloai-friction-reminder');
    const param = (key: string) => reminder.params.find((found) => found.key === key);
    const text = (name: string) => reminder.texts.find((found) => found.text === name);

    expect([reminder.state, param('min_tools'), param('weights.reject'), param('weights.interrupt'), text('task'), text('problem')]).toEqual([
      { kind: 'replaced', path: 'hooks/soloai-friction-reminder/', inherited: null },
      { key: 'min_tools', soloai: 15, team: 30 },
      { key: 'weights.reject', soloai: 20, team: 30 },
      { key: 'weights.interrupt', soloai: 20, team: null },
      { text: 'task', file: 'task.md', replaced: true },
      { text: 'problem', file: 'problem.md', replaced: false },
    ]);
  });

  it('counts what a folder holding only the texts it changes takes from soloai\'s', async () => {
    await write({ 'hooks/soloai-friction-reminder/task.md': 'Our task: {{ task }}\n' });

    const reminder = await defaultHook('soloai-friction-reminder');

    expect([reminder.state, reminder.texts.filter((text) => text.replaced).map((text) => text.text)]).toEqual([
      { kind: 'replaced', path: 'hooks/soloai-friction-reminder/', inherited: { soloaiVersion: PACKAGE_VERSION, own: 1, soloai: 26 } },
      ['task'],
    ]);
  });

  it('names why pull refuses a replacement, with the value it refuses, and lists it once', async () => {
    await fse.copy(shippedFolder('soloai-friction-reminder'), path.join(repo, 'hooks', 'soloai-friction-reminder'));
    await write({ 'hooks/soloai-friction-reminder/params.yaml': 'min_tools: 5000\n' });

    const reminder = await defaultHook('soloai-friction-reminder');
    const hooks = await listOf('hooks');

    expect([reminder.state, reminder.params.find((found) => found.key === 'min_tools'), reminder.delivered, hooks.resources, hooks.problems]).toEqual([
      {
        kind: 'refused',
        path: 'hooks/soloai-friction-reminder/',
        messages: ['hooks/soloai-friction-reminder/ is refused, and soloai\'s default stays in force until it is fixed: params.yaml: min_tools must be a whole number from 1 to 1000'],
      },
      { key: 'min_tools', soloai: 15, team: 5000 },
      null,
      [],
      [],
    ]);
  });

  it('counts a text as changed only where what the hint reads for the team\'s language differs from soloai\'s', async () => {
    await fse.copy(shippedFolder('soloai-friction-reminder'), path.join(repo, 'hooks', 'soloai-friction-reminder'));
    await write({ 'hooks/soloai-friction-reminder/problem.md': 'Ours, in English only.\n' });
    const chinese = SoloaiConfigSchema.parse({ ...teamConfig, language: 'zh' });

    const [inChinese, inBase] = await Promise.all([defaultHook('soloai-friction-reminder', chinese), defaultHook('soloai-friction-reminder')]);

    expect([inChinese.texts.find(({ text }) => text === 'problem'), inBase.texts.find(({ text }) => text === 'problem')]).toEqual([
      { text: 'problem', file: 'problem.zh.md', replaced: false },
      { text: 'problem', file: 'problem.md', replaced: true },
    ]);
  });

  it('names the variant of each text the hint reads for the team\'s language, from the folder in force', async () => {
    await fse.copy(shippedFolder('soloai-friction-reminder'), path.join(repo, 'hooks', 'soloai-friction-reminder'));
    await fse.remove(path.join(repo, 'hooks', 'soloai-friction-reminder', 'task.zh.md'));
    const chinese = SoloaiConfigSchema.parse({ ...teamConfig, language: 'zh' });

    const reminder = await defaultHook('soloai-friction-reminder', chinese);
    const envHint = await defaultHook('soloai-env-hint', chinese);

    expect([reminder.texts.find(({ text }) => text === 'task'), reminder.texts.find(({ text }) => text === 'gap'), envHint.state, envHint.params]).toEqual([
      { text: 'task', file: 'task.md', replaced: true },
      { text: 'gap', file: 'gap.zh.md', replaced: false },
      { kind: 'soloai' },
      [],
    ]);
  });
});

/** Suite `name`'s `SUITE.yaml`, run `repetitions` times, and its one task. */
const suite = (name: string, repetitions = 1): Record<string, string> => ({
  SUITE: `schemaVersion: v1alpha1\nname: ${name}\nrepo: https://github.com/fixture/app.git\ndefaults:\n  tool: claude\narms:\n  - name: now\nrepetitions: ${repetitions}\ntimeout: 10m\n`,
  task: 'schemaVersion: v1alpha1\ntitle: Fix it\nprompt: Fix.\nstartingCommit: 0123456789abcdef0123456789abcdef01234567\ncheck: { run: node test.js, protect: [test.js] }\n',
});

/** Suite `name` in `dir`, `benchmarks/[<ns>/]<name>`. */
const suiteAt = (dir: string, name: string, repetitions = 1): Record<string, string> => {
  const { SUITE, task } = suite(name, repetitions);

  return { [`${dir}/SUITE.yaml`]: SUITE, [`${dir}/tasks/fix.yaml`]: task };
};

describe('benchmark suites on the Resources page', () => {
  it('names each suite folder\'s layer, what it replaces, whether it applies, and what pull prints about an invalid one', async () => {
    await write({
      ...suiteAt('benchmarks/smoke', 'smoke'),
      ...suiteAt('benchmarks/payments/smoke', 'smoke'),
      ...suiteAt('benchmarks/billing/smoke', 'smoke'),
      ...suiteAt('benchmarks/broken', 'broken', 0),
    });

    const { resources, marker } = await listOf('benchmarks');
    const broken = resources.find((resource) => resource.name === 'broken');

    expect([marker, resources.map((resource) => [resource.name, layerName(resource.layer), resource.form, resource.path, resource.state.kind, resource.replaces?.path ?? null]).sort()]).toEqual([
      'SUITE.yaml',
      [
        ['broken', 'root', 'folder', 'benchmarks/broken/', 'invalid', null],
        ['smoke', 'billing', 'folder', 'benchmarks/billing/smoke/', 'inactive', null],
        ['smoke', 'payments', 'folder', 'benchmarks/payments/smoke/', 'in-force', 'benchmarks/smoke/'],
        ['smoke', 'root', 'folder', 'benchmarks/smoke/', 'replaced', null],
      ],
    ]);
    expect(broken?.state).toEqual({ kind: 'invalid', message: expect.stringMatching(/^benchmarks\/broken\/SUITE\.yaml:\d+: field "repetitions": /), fallback: 'none' });
  });
});

describe('rule folders on the Resources page', () => {
  /** A member of `checkout` in a project at the sandbox, whose Claude Code and Codex receive rules: both are installed there. */
  const projectMember = (): LocalConfig => ({ ...member(), scope: 'project', projectRoot: path.join(sandbox, 'checkout'), enabledAgents: ['claude', 'codex'] });
  const zhTeam = SoloaiConfigSchema.parse({ team: 'acme', repo: 'https://example.test/acme/team.git', language: 'zh' });

  beforeEach(async () => {
    vi.stubEnv('HOME', path.join(sandbox, 'home'));
    await fse.ensureDir(path.join(sandbox, 'home', '.codex'));
    await fse.ensureDir(path.join(sandbox, 'checkout', '.claude'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('lists a folder with its files, the variant pull reads for the team\'s language, and where each tool reads it', async () => {
    await write({
      'rules/api-style/RULE.md': '---\ndescription: API style\n---\nFollow ${SOLOAI_RULE_DIR}/checklist.md.\n',
      'rules/api-style/RULE.zh.md': '遵循 ${SOLOAI_RULE_DIR}/checklist.md。\n',
      'rules/api-style/checklist.md': '- Name things.\n',
      'rules/plain.md': 'A rule file.\n',
    });

    const list = (await collectLayeredResources(projectMember(), zhTeam)).types.find((found) => found.type === 'rules');
    const delivered = path.join(sandbox, 'checkout', '.soloai', 'delivered', 'rules', 'api-style');

    expect(list?.resources.filter((resource) => resource.layer.kind !== 'soloai')).toEqual([{
      name: 'api-style',
      layer: { kind: 'root' },
      form: 'folder',
      path: 'rules/api-style/',
      replaces: null,
      state: { kind: 'in-force' },
      folder: {
        files: [
          { path: 'RULE.md', bytes: 71, executable: false },
          { path: 'RULE.zh.md', bytes: 42, executable: false },
          { path: 'checklist.md', bytes: 15, executable: false },
        ],
        bytes: 128,
        limit: null,
        inherited: null,
        delivered: { path: delivered, present: false, by: 'pull' },
        runs: null,
        variant: 'RULE.zh.md',
        reads: [
          { tool: 'claude', reach: 'worktree', path: delivered.split(path.sep).join('/') },
          { tool: 'codex', reach: 'worktree', path: '.soloai/delivered/rules/api-style' },
        ],
      },
    }]);
  });

  it('names the root rule a namespace folder replaces, file or folder, and a folder in a namespace this member does not activate', async () => {
    await write({
      'manifest/projects.yaml': PROJECTS.replace('benchmarks: [payments] }', 'benchmarks: [payments], knowledge: [payments] }').replace('benchmarks: [billing] }', 'benchmarks: [billing], knowledge: [billing] }'),
      'rules/api-style/RULE.md': 'Root.\n',
      'rules/payments/api-style/RULE.md': 'Payments.\n',
      'rules/billing/api-style/RULE.md': 'Billing.\n',
      'rules/testing.md': 'Test it.\n',
      'rules/payments/testing/RULE.md': 'Test payments.\n',
    });

    const list = (await collectLayeredResources(projectMember(), teamConfig)).types.find((found) => found.type === 'rules');

    const team = list?.resources.filter((resource) => resource.layer.kind !== 'soloai') ?? [];

    expect(team.map((resource) => [resource.path, layerName(resource.layer), resource.state, resource.replaces]).sort()).toEqual([
      ['rules/api-style/', 'root', { kind: 'replaced', by: 'rules/payments/api-style/' }, null],
      ['rules/billing/api-style/', 'billing', { kind: 'inactive' }, null],
      ['rules/payments/api-style/', 'payments', { kind: 'in-force' }, { layer: { kind: 'root' }, form: 'folder', path: 'rules/api-style/' }],
      ['rules/payments/testing/', 'payments', { kind: 'in-force' }, { layer: { kind: 'root' }, form: 'file', path: 'rules/testing.md' }],
    ]);
  });

  it('tells a folder the member\'s tag subscriptions leave out from one outside its namespaces', async () => {
    await write({
      'tags.yaml': 'skills: {}\nrules:\n  api-style: [frontend]\n',
      'rules/api-style/RULE.md': 'Style.\n',
    });

    const list = (await collectLayeredResources({ ...projectMember(), subscribedTags: ['backend'] }, teamConfig)).types.find((found) => found.type === 'rules');

    const team = list?.resources.filter((resource) => resource.layer.kind !== 'soloai') ?? [];

    expect(team.map((resource) => [resource.path, resource.state, resource.folder?.reads ?? null])).toEqual([['rules/api-style/', { kind: 'unsubscribed' }, null]]);
  });

  it('keeps soloai\'s recall rule in force beside the team\'s folder pull refuses, with what pull prints', async () => {
    await write({ 'rules/soloai-recall/RULE.md': 'Search the knowledge base first.\n' });
    const enTeam = SoloaiConfigSchema.parse({ team: 'acme', repo: 'https://example.test/acme/team.git', language: 'en' });

    const list = (await collectLayeredResources({ ...projectMember(), recallEnabled: true }, enTeam)).types.find((found) => found.type === 'rules');
    const recall = list?.resources.filter((resource) => resource.name === 'soloai-recall') ?? [];

    expect(recall.map((resource) => [resource.layer.kind, resource.path, resource.state, resource.folder?.variant, resource.folder?.files.map((file) => file.path).sort()])).toEqual([
      ['root', 'rules/soloai-recall/', {
        kind: 'refused',
        message: 'rules/soloai-recall/ is not used, so soloai\'s recall rule stays in force: RULE.md does not contain "Nothing was searched:"; RULE.md does not contain "Recall skips the older index". Fix the folder in the team repo.',
      }, 'RULE.md', ['README.md', 'README.zh-CN.md', 'RULE.md', 'block-direct.md', 'block.en.md', 'block.md']],
      ['soloai', 'rules/soloai-recall/', { kind: 'in-force' }, 'RULE.en.md', ['README.md', 'README.zh-CN.md', 'RULE.en.md', 'RULE.md', 'block-direct.md', 'block.en.md', 'block.md']],
    ]);
    expect(list?.problems).toEqual([]);
  });

  it('names the team\'s recall folder in force over soloai\'s, and both off while recall is off', async () => {
    await fse.copy(path.join(import.meta.dirname, '..', '..', 'rules', 'soloai-recall'), path.join(repo, 'rules', 'soloai-recall'));
    const states = async (recallEnabled: boolean): Promise<unknown[]> => (await collectLayeredResources({ ...projectMember(), recallEnabled }, teamConfig)).types
      .find((found) => found.type === 'rules')?.resources.filter((resource) => resource.name === 'soloai-recall')
      .map((resource) => [resource.layer.kind, resource.state, resource.replaces?.layer.kind ?? null]) ?? [];

    expect(await states(true)).toEqual([['root', { kind: 'in-force' }, 'soloai'], ['soloai', { kind: 'replaced', by: 'rules/soloai-recall/' }, null]]);
    expect(await states(false)).toEqual([['root', { kind: 'off' }, null], ['soloai', { kind: 'off' }, null]]);
  });
});
