import { cp, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  autoDetectInit,
  loadTeamConfig,
  resolveRepoConfigPath,
  saveLocalConfigForScope,
} from './config.js';
import {
  conflictKey,
  hashCanonicalJson,
  hashPath,
  hashString,
  previewPath,
  previewText,
  resolveConflicts,
  type ConflictCandidate,
  type ConflictChoice,
  type ConflictResourceType,
  type PendingConflictItem,
  type PromptChoiceFn,
} from './conflicts/index.js';
import { resolveMcpTargets } from './mcp-reconcile.js';
import { loadProjectsManifest, resolveProjectResourceNamespaces } from './projects.js';
import {
  isTomlMcp,
  MCP_SERVER_KEY,
  renderJsonEntry,
  renderTomlMcpBlock,
} from './resources/mcp-format.js';
import { readTeamMcpFile, teamMcpToDef, type TeamMcpServer } from './resources/mcp.js';
import { withSkillFrontmatter } from './resources/skills.js';
import { loadRolesManifestIfPresent, resolveRoleResourceNamespaces } from './roles.js';
import {
  getDataHome,
  getLegacyTeamaiHomeDir,
  getSoloaiHomeDir,
  isAgentExcluded,
  ProviderNameSchema,
  resolveBaseDir,
  TeamSourceConfigSchema,
  type GlobalOptions,
  type LocalConfig,
  type SoloaiConfig,
  type TeamSourceConfig,
} from './types.js';
import { injectClaudeMdSection, removeClaudeMdSection } from './utils/claudemd.js';
import { ensureDir, writeFileAtomic } from './utils/fs.js';
import { createGit, isGitRepo, pullRepo } from './utils/git.js';
import { log } from '@soloai/shared/log';
import { spliceTomlTable } from './utils/toml.js';

async function fileExists(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

async function dirExists(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

function resolveToolPath(rawRel: string, baseDir: string): string {
  const expanded = rawRel.replace(/^~(?=\/|$)/, path.dirname(getSoloaiHomeDir()));
  return path.isAbsolute(expanded) ? expanded : path.resolve(baseDir, expanded);
}

async function cloneRepo(repoUrl: string, targetDir: string): Promise<void> {
  const git = createGit(path.dirname(targetDir));
  await git.clone(repoUrl, targetDir);
}

export interface LegacyTeamaiDetection {
  exists: boolean;
  homeDir: string;
  configPath: string;
  repoPath?: string;
  repoUrl?: string;
  role?: string;
  additionalRoles?: string[];
  projects?: string[];
}

interface ScannedItem {
  type: ConflictResourceType;
  name: string;
  hash: string;
  sourcePath: string;
  preview: string;
  /** Payload for structured resources (MCP, env, model). */
  mcpServer?: TeamMcpServer;
  envEntry?: { value?: string; description?: string; secret?: boolean };
  modelEntry?: Record<string, unknown>;
  textContent?: string;
}

interface TeamDeliveredRecord {
  version: 1;
  /** Delivered skill/rule/agent/workflow/scorer file or directory paths. */
  paths: Array<{ source: string; path: string }>;
  /** Delivered MCP server names per target config file. */
  mcp: Array<{ source: string; file: string; format: string; serverName: string }>;
  /** Delivered culture instruction markers per instruction file. */
  instructions: Array<{ source: string; file: string; startMarker: string; endMarker: string }>;
}

const TEAM_DELIVERED_FILENAME = 'team-delivered.json';

export function getTeamSourcesDir(dataHome?: string): string {
  return path.join(dataHome ?? getSoloaiHomeDir(), 'team-sources');
}

export function getTeamSourceLocalPath(source: TeamSourceConfig, dataHome?: string): string {
  if (source.localPath) return source.localPath;
  return path.join(getTeamSourcesDir(dataHome), source.name);
}

function getTeamDeliveredPath(dataHome?: string): string {
  return path.join(dataHome ?? getSoloaiHomeDir(), TEAM_DELIVERED_FILENAME);
}

async function loadTeamDelivered(dataHome?: string): Promise<TeamDeliveredRecord> {
  try {
    const raw = await readFile(getTeamDeliveredPath(dataHome), 'utf-8');
    const parsed = JSON.parse(raw) as Partial<TeamDeliveredRecord>;
    return {
      version: 1,
      paths: Array.isArray(parsed.paths) ? parsed.paths : [],
      mcp: Array.isArray(parsed.mcp) ? parsed.mcp : [],
      instructions: Array.isArray(parsed.instructions) ? parsed.instructions : [],
    };
  } catch {
    return { version: 1, paths: [], mcp: [], instructions: [] };
  }
}

async function saveTeamDelivered(record: TeamDeliveredRecord, dataHome?: string): Promise<void> {
  await writeFileAtomic(getTeamDeliveredPath(dataHome), `${JSON.stringify(record, null, 2)}\n`);
}

/**
 * Inspect an existing official TeamAI (`~/.teamai`) installation strictly read-only.
 */
export async function detectLegacyTeamaiInstallation(): Promise<LegacyTeamaiDetection> {
  const homeDir = getLegacyTeamaiHomeDir();
  const configPath = path.join(homeDir, 'config.yaml');
  if (!(await fileExists(configPath))) {
    return { exists: false, homeDir, configPath };
  }

  try {
    const raw = await readFile(configPath, 'utf-8');
    const parsed = (parseYaml(raw) ?? {}) as Record<string, unknown>;
    const repoObj = (parsed.repo ?? {}) as Record<string, unknown>;
    const repoPath = typeof repoObj.localPath === 'string'
      ? repoObj.localPath.replace(/^~(?=\/|$)/, path.dirname(homeDir))
      : path.join(homeDir, 'repo');
    const repoUrl = typeof repoObj.url === 'string' ? repoObj.url : undefined;
    const role = typeof parsed.role === 'string' ? parsed.role : undefined;
    const additionalRoles = Array.isArray(parsed.additionalRoles)
      ? parsed.additionalRoles.filter((v): v is string => typeof v === 'string')
      : undefined;
    const projects = Array.isArray(parsed.projects)
      ? parsed.projects.filter((v): v is string => typeof v === 'string')
      : undefined;

    return {
      exists: true,
      homeDir,
      configPath,
      repoPath: (await dirExists(repoPath)) ? repoPath : undefined,
      repoUrl,
      role,
      additionalRoles,
      projects,
    };
  } catch {
    return { exists: true, homeDir, configPath };
  }
}

function sanitizeSourceAlias(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\.git$/i, '')
    .split(/[/:\\]/)
    .filter(Boolean)
    .pop() ?? 'team';
  const slug = cleaned.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'team';
}

function normalizeTeamRepoUrl(repoInput: string, provider?: string): string {
  const trimmed = repoInput.trim();
  if (/^(https?:\/\/|ssh:\/\/|git@|file:\/\/|\/|\.)/.test(trimmed)) {
    return trimmed;
  }
  const hostMap: Record<string, string> = {
    github: 'https://github.com',
    gitlab: 'https://gitlab.com',
    gitcode: 'https://gitcode.com',
    codeup: 'https://codeup.aliyun.com',
  };
  const host = hostMap[provider ?? 'github'] ?? 'https://github.com';
  return `${host}/${trimmed.replace(/^\/+/, '')}.git`;
}

/**
 * Resolve active namespaces (root `""` plus role/project namespaces) for a TeamAI source.
 */
async function resolveSourceNamespaces(
  repoRoot: string,
  source: Pick<TeamSourceConfig, 'role' | 'additionalRoles' | 'projects'>,
): Promise<{
  skills: string[];
  rules: string[];
  agents: string[];
  mcp: string[];
  env: string[];
}> {
  const empty = { skills: [''], rules: [''], agents: [''], mcp: [''], env: [''] };
  const rolesManifest = await loadRolesManifestIfPresent(repoRoot).catch(() => null);
  const projectsManifest = await loadProjectsManifest(repoRoot).catch(() => null);

  const skillNs = new Set<string>(['']);
  const ruleNs = new Set<string>(['']);
  const agentNs = new Set<string>(['']);
  const mcpNs = new Set<string>(['']);
  const envNs = new Set<string>(['']);

  if (rolesManifest && source.role) {
    const roleIds = [source.role, ...(source.additionalRoles ?? [])];
    const resolved = resolveRoleResourceNamespaces({
      manifest: rolesManifest,
      primaryRole: roleIds[0]!,
      additionalRoles: roleIds.slice(1),
    });
    for (const ns of resolved.skills) skillNs.add(ns);
    for (const ns of resolved.knowledge) {
      ruleNs.add(ns);
      agentNs.add(ns);
      mcpNs.add(ns);
      envNs.add(ns);
    }
  } else if (source.role) {
    skillNs.add(source.role);
    ruleNs.add(source.role);
    agentNs.add(source.role);
    mcpNs.add(source.role);
    envNs.add(source.role);
  }

  if (projectsManifest && source.projects && source.projects.length > 0) {
    const resolved = resolveProjectResourceNamespaces({
      manifest: projectsManifest,
      activeProjects: source.projects,
    });
    for (const ns of resolved.skills) skillNs.add(ns);
    for (const ns of resolved.knowledge) ruleNs.add(ns);
    for (const ns of resolved.agents) agentNs.add(ns);
    for (const ns of resolved.mcp ?? []) mcpNs.add(ns);
    for (const ns of resolved.env ?? []) envNs.add(ns);
  }

  return {
    skills: [...skillNs],
    rules: [...ruleNs],
    agents: [...agentNs],
    mcp: [...mcpNs],
    env: [...envNs],
  };
}

async function scanSkillsInRoot(repoRoot: string, namespaces: string[]): Promise<Map<string, ScannedItem>> {
  const result = new Map<string, ScannedItem>();
  const skillsRoot = path.join(repoRoot, 'skills');
  if (!(await dirExists(skillsRoot))) return result;

  for (const ns of namespaces) {
    const baseDir = ns ? path.join(skillsRoot, ns) : skillsRoot;
    if (!(await dirExists(baseDir))) continue;
    const entries = await readdir(baseDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const skillDir = path.join(baseDir, entry.name);
      if (!(await fileExists(path.join(skillDir, 'SKILL.md')))) continue;
      const hash = await hashPath(skillDir);
      const preview = await previewPath(skillDir);
      result.set(entry.name, {
        type: 'skill',
        name: entry.name,
        hash,
        sourcePath: skillDir,
        preview,
      });
    }
  }
  return result;
}

async function scanRulesInRoot(repoRoot: string, namespaces: string[]): Promise<Map<string, ScannedItem>> {
  const result = new Map<string, ScannedItem>();
  const rulesRoot = path.join(repoRoot, 'rules');
  if (!(await dirExists(rulesRoot))) return result;

  for (const ns of namespaces) {
    const baseDir = ns ? path.join(rulesRoot, ns) : rulesRoot;
    if (!(await dirExists(baseDir))) continue;
    const entries = await readdir(baseDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith('.') || !/\.(md|mdc)$/i.test(entry.name)) continue;
      const abs = path.join(baseDir, entry.name);
      const stem = entry.name.replace(/\.(md|mdc)$/i, '');
      const textContent = await readFile(abs, 'utf-8');
      result.set(stem, {
        type: 'rule',
        name: stem,
        hash: hashString(textContent),
        sourcePath: abs,
        preview: previewText(textContent),
        textContent,
      });
    }
  }
  return result;
}

async function scanAgentsInRoot(repoRoot: string, namespaces: string[]): Promise<Map<string, ScannedItem>> {
  const result = new Map<string, ScannedItem>();
  const agentsRoot = path.join(repoRoot, 'agents');
  if (!(await dirExists(agentsRoot))) return result;

  for (const ns of namespaces) {
    const baseDir = ns ? path.join(agentsRoot, ns) : agentsRoot;
    if (!(await dirExists(baseDir))) continue;
    const entries = await readdir(baseDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isFile() && /\.md$/i.test(entry.name)) {
        const abs = path.join(baseDir, entry.name);
        const stem = entry.name.replace(/\.md$/i, '');
        const textContent = await readFile(abs, 'utf-8');
        result.set(stem, {
          type: 'agent',
          name: stem,
          hash: hashString(textContent),
          sourcePath: abs,
          preview: previewText(textContent),
          textContent,
        });
      }
    }
  }
  return result;
}

async function scanMcpInRoot(repoRoot: string, namespaces: string[]): Promise<Map<string, ScannedItem>> {
  const result = new Map<string, ScannedItem>();
  const mcpRoot = path.join(repoRoot, 'mcp');
  if (!(await dirExists(mcpRoot))) return result;

  for (const ns of namespaces) {
    const rel = ns ? `mcp/${ns}/mcp.yaml` : 'mcp/mcp.yaml';
    const abs = path.join(repoRoot, rel);
    const parsed = await readTeamMcpFile(abs, rel).catch(() => null);
    if (!parsed || !parsed.ok) continue;
    for (const server of parsed.entries) {
      const def = teamMcpToDef(server);
      result.set(server.name, {
        type: 'mcp',
        name: server.name,
        hash: hashCanonicalJson(def),
        sourcePath: abs,
        preview: previewText(JSON.stringify(def, null, 2)),
        mcpServer: server,
      });
    }
  }
  return result;
}

async function scanWorkflowsInRoot(repoRoot: string): Promise<Map<string, ScannedItem>> {
  const result = new Map<string, ScannedItem>();
  const wfRoot = path.join(repoRoot, 'workflows');
  if (!(await dirExists(wfRoot))) return result;

  const entries = await readdir(wfRoot, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isFile() && /\.ya?ml$/i.test(entry.name)) {
      const abs = path.join(wfRoot, entry.name);
      const name = entry.name.replace(/\.ya?ml$/i, '');
      const textContent = await readFile(abs, 'utf-8');
      result.set(name, {
        type: 'workflow',
        name,
        hash: hashString(textContent),
        sourcePath: abs,
        preview: previewText(textContent),
        textContent,
      });
    } else if (entry.isDirectory()) {
      const abs = path.join(wfRoot, entry.name);
      if (await fileExists(path.join(abs, 'WORKFLOW.yaml'))) {
        result.set(entry.name, {
          type: 'workflow',
          name: entry.name,
          hash: await hashPath(abs),
          sourcePath: abs,
          preview: await previewPath(abs),
        });
      }
    }
  }
  return result;
}

async function scanScorersInRoot(repoRoot: string): Promise<Map<string, ScannedItem>> {
  const result = new Map<string, ScannedItem>();
  const scorersRoot = path.join(repoRoot, 'scorers');
  if (!(await dirExists(scorersRoot))) return result;

  const entries = await readdir(scorersRoot, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith('.') || !/\.md$/i.test(entry.name)) continue;
    const abs = path.join(scorersRoot, entry.name);
    const name = entry.name.replace(/\.md$/i, '');
    const textContent = await readFile(abs, 'utf-8');
    result.set(name, {
      type: 'scorer',
      name,
      hash: hashString(textContent),
      sourcePath: abs,
      preview: previewText(textContent),
      textContent,
    });
  }
  return result;
}

async function scanEnvInRoot(repoRoot: string, namespaces: string[]): Promise<Map<string, ScannedItem>> {
  const result = new Map<string, ScannedItem>();
  const envRoot = path.join(repoRoot, 'env');
  if (!(await dirExists(envRoot))) return result;

  for (const ns of namespaces) {
    const abs = ns ? path.join(envRoot, ns, 'env.yaml') : path.join(envRoot, 'env.yaml');
    if (!(await fileExists(abs))) continue;
    try {
      const raw = await readFile(abs, 'utf-8');
      const parsed = (parseYaml(raw) ?? {}) as Record<string, unknown>;
      const vars = (parsed.variables ?? parsed.env ?? parsed) as Record<string, unknown>;
      if (!vars || typeof vars !== 'object') continue;
      for (const [key, val] of Object.entries(vars)) {
        if (!/^[A-Z0-9_]+$/i.test(key)) continue;
        const entryObj = typeof val === 'object' && val !== null
          ? (val as { value?: string; description?: string; secret?: boolean })
          : { value: String(val ?? '') };
        result.set(key, {
          type: 'env',
          name: key,
          hash: hashCanonicalJson(entryObj),
          sourcePath: abs,
          preview: entryObj.secret ? `${key} (secret)` : `${key}=${entryObj.value ?? ''}`,
          envEntry: entryObj,
        });
      }
    } catch {
      // skip malformed env file
    }
  }
  return result;
}

async function scanModelsInRoot(repoRoot: string): Promise<Map<string, ScannedItem>> {
  const result = new Map<string, ScannedItem>();
  const abs = path.join(repoRoot, 'models', 'models.yaml');
  if (!(await fileExists(abs))) return result;
  try {
    const raw = await readFile(abs, 'utf-8');
    const parsed = (parseYaml(raw) ?? {}) as Record<string, unknown>;
    const profiles = (parsed.profiles ?? parsed.models ?? {}) as Record<string, unknown>;
    for (const [name, def] of Object.entries(profiles)) {
      if (!def || typeof def !== 'object') continue;
      result.set(name, {
        type: 'model',
        name,
        hash: hashCanonicalJson(def),
        sourcePath: abs,
        preview: previewText(JSON.stringify(def, null, 2)),
        modelEntry: def as Record<string, unknown>,
      });
    }
  } catch {
    // skip malformed models.yaml
  }
  return result;
}

async function scanHooksInRoot(repoRoot: string): Promise<Map<string, ScannedItem>> {
  const result = new Map<string, ScannedItem>();
  const hooksRoot = path.join(repoRoot, 'hooks');
  if (!(await dirExists(hooksRoot))) return result;
  const entries = await readdir(hooksRoot, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const abs = path.join(hooksRoot, entry.name);
    result.set(entry.name, {
      type: 'hook',
      name: entry.name,
      hash: await hashPath(abs),
      sourcePath: abs,
      preview: await previewPath(abs),
    });
  }
  return result;
}

async function scanCultureInRoot(repoRoot: string): Promise<ScannedItem | null> {
  const abs = path.join(repoRoot, 'culture.md');
  if (!(await fileExists(abs))) return null;
  const textContent = await readFile(abs, 'utf-8');
  return {
    type: 'instructions',
    name: 'culture.md',
    hash: hashString(textContent),
    sourcePath: abs,
    preview: previewText(textContent),
    textContent,
  };
}

interface ScannedBundle {
  skills: Map<string, ScannedItem>;
  rules: Map<string, ScannedItem>;
  agents: Map<string, ScannedItem>;
  mcp: Map<string, ScannedItem>;
  env: Map<string, ScannedItem>;
  models: Map<string, ScannedItem>;
  workflows: Map<string, ScannedItem>;
  scorers: Map<string, ScannedItem>;
  hooks: Map<string, ScannedItem>;
  culture: ScannedItem | null;
}

async function scanRepoBundle(
  repoRoot: string,
  ns: { skills: string[]; rules: string[]; agents: string[]; mcp: string[]; env: string[] },
): Promise<ScannedBundle> {
  const [skills, rules, agents, mcp, env, models, workflows, scorers, hooks, culture] = await Promise.all([
    scanSkillsInRoot(repoRoot, ns.skills),
    scanRulesInRoot(repoRoot, ns.rules),
    scanAgentsInRoot(repoRoot, ns.agents),
    scanMcpInRoot(repoRoot, ns.mcp),
    scanEnvInRoot(repoRoot, ns.env),
    scanModelsInRoot(repoRoot),
    scanWorkflowsInRoot(repoRoot),
    scanScorersInRoot(repoRoot),
    scanHooksInRoot(repoRoot),
    scanCultureInRoot(repoRoot),
  ]);
  return { skills, rules, agents, mcp, env, models, workflows, scorers, hooks, culture };
}

/** Resolve target tool directories currently active on this machine for a given resource field. */
async function activeToolTargetDirs(
  teamConfig: SoloaiConfig,
  localConfig: LocalConfig,
  field: 'skills' | 'rules' | 'agents' | 'claudemd',
): Promise<Array<{ tool: string; targetPath: string }>> {
  const baseDir = resolveBaseDir(localConfig);
  const results: Array<{ tool: string; targetPath: string }> = [];
  const seen = new Set<string>();

  for (const [toolName, paths] of Object.entries(teamConfig.toolPaths)) {
    if (isAgentExcluded(localConfig, toolName)) continue;
    const rawRel = localConfig.scope === 'user'
      ? (paths.userScope?.[field] ?? paths[field])
      : paths[field];
    if (!rawRel) continue;
    const targetPath = resolveToolPath(rawRel, baseDir);
    if (seen.has(targetPath)) continue;

    // Only deliver into tools that are installed (parent tool root exists) or explicitly configured.
    const parentRoot = path.dirname(targetPath);
    const explicitlyEnabled = localConfig.enabledAgents?.includes(toolName) || localConfig.ai?.tool === toolName;
    if (!explicitlyEnabled && !(await dirExists(parentRoot))) continue;

    seen.add(targetPath);
    results.push({ tool: toolName, targetPath });
  }
  return results;
}

async function deliverSkillCopy(
  sourceDir: string,
  destDir: string,
  destSkillName: string,
): Promise<void> {
  await rm(destDir, { recursive: true, force: true });
  await ensureDir(path.dirname(destDir));
  await cp(sourceDir, destDir, { recursive: true });
  const skillMd = path.join(destDir, 'SKILL.md');
  if (await fileExists(skillMd)) {
    const raw = await readFile(skillMd, 'utf-8');
    let updated = withSkillFrontmatter(raw, destSkillName);
    updated = updated.replace(/^(---\r?\n[\s\S]*?\r?\n)name:\s*[^\r\n]+/m, `$1name: ${destSkillName}`);
    updated = updated.replace(/^(---\r?\n)name:\s*[^\r\n]+/m, `$1name: ${destSkillName}`);
    if (updated !== raw) {
      await writeFileAtomic(skillMd, updated);
    }
  }
}

async function deliverMcpEntryToTargets(
  teamConfig: SoloaiConfig,
  localConfig: LocalConfig,
  server: TeamMcpServer,
  sourceAlias: string,
  deliveredMcp: TeamDeliveredRecord['mcp'],
): Promise<void> {
  const targets = await resolveMcpTargets(teamConfig, localConfig);
  const def = teamMcpToDef(server);

  for (const target of targets) {
    if (target.undetected) continue;
    try {
      if (isTomlMcp(target.format)) {
        const existing = (await fileExists(target.file)) ? await readFile(target.file, 'utf-8') : '';
        const block = renderTomlMcpBlock(target.format, def);
        const updated = spliceTomlTable(existing, ['mcp_servers', server.name], block);
        await writeFileAtomic(target.file, updated);
      } else {
        let doc: Record<string, unknown> = {};
        if (await fileExists(target.file)) {
          try {
            doc = JSON.parse(await readFile(target.file, 'utf-8')) as Record<string, unknown>;
          } catch {
            continue;
          }
        }
        const containerKey = MCP_SERVER_KEY[target.format] ?? 'mcpServers';
        const existingContainer = (doc[containerKey] && typeof doc[containerKey] === 'object'
          ? doc[containerKey]
          : {}) as Record<string, unknown>;
        const rendered = renderJsonEntry(target.format, def);
        if (!rendered) continue;
        existingContainer[server.name] = rendered;
        doc[containerKey] = existingContainer;
        await writeFileAtomic(target.file, `${JSON.stringify(doc, null, 2)}\n`);
      }
      deliveredMcp.push({
        source: sourceAlias,
        file: target.file,
        format: target.format,
        serverName: server.name,
      });
    } catch (e) {
      log.debug(`Skipped team MCP delivery to ${target.file}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

async function removeDeliveredMcpEntry(entry: TeamDeliveredRecord['mcp'][number]): Promise<void> {
  if (!(await fileExists(entry.file))) return;
  try {
    if (entry.format === 'codex' || entry.format === 'grok' || entry.file.endsWith('.toml')) {
      const existing = await readFile(entry.file, 'utf-8');
      const updated = spliceTomlTable(existing, ['mcp_servers', entry.serverName], null);
      if (updated !== existing) await writeFileAtomic(entry.file, updated);
      return;
    }
    const doc = JSON.parse(await readFile(entry.file, 'utf-8')) as Record<string, unknown>;
    const containerKey = (MCP_SERVER_KEY as Record<string, string>)[entry.format] ?? 'mcpServers';
    const container = doc[containerKey] as Record<string, unknown> | undefined;
    if (container && entry.serverName in container) {
      delete container[entry.serverName];
      await writeFileAtomic(entry.file, `${JSON.stringify(doc, null, 2)}\n`);
    }
  } catch {
    // best-effort cleanup
  }
}

async function cleanupDeliveredForSources(
  previous: TeamDeliveredRecord,
  keepKeys: Set<string>,
  keepMcpKeys: Set<string>,
  keepInstructionKeys: Set<string>,
): Promise<void> {
  for (const item of previous.paths) {
    if (!keepKeys.has(item.path)) {
      await rm(item.path, { recursive: true, force: true }).catch(() => {});
    }
  }
  for (const entry of previous.mcp) {
    const id = `${entry.file}::${entry.serverName}`;
    if (!keepMcpKeys.has(id)) {
      await removeDeliveredMcpEntry(entry);
    }
  }
  for (const inst of previous.instructions) {
    const id = `${inst.file}::${inst.startMarker}`;
    if (!keepInstructionKeys.has(id)) {
      await removeClaudeMdSection(inst.file, inst.startMarker, inst.endMarker).catch(() => {});
    }
  }
}

export interface SyncTeamSourcesOptions {
  interactive?: boolean;
  silent?: boolean;
  dryRun?: boolean;
  promptChoice?: PromptChoiceFn;
}

export interface SyncTeamSourcesSummary {
  sourcesSynced: number;
  teamItemsDelivered: number;
  conflictsDetected: number;
  pendingConflicts: PendingConflictItem[];
}

/**
 * Sync all enabled attached TeamAI upstream repositories (read-only),
 * run Personal vs Team conflict detection & resolution, and deliver
 * team-only / team-selected / both-prefixed items cleanly into local tools.
 */
export async function syncAttachedTeamSources(
  localConfig: LocalConfig,
  teamConfig: SoloaiConfig,
  options: SyncTeamSourcesOptions = {},
): Promise<SyncTeamSourcesSummary> {
  const dataHome = getDataHome(localConfig);
  const sources = (localConfig.teamSources ?? []).filter((s) => s.enabled !== false);
  const previousDelivered = await loadTeamDelivered(dataHome);

  if (sources.length === 0) {
    // Clean up any leftover team deliveries if all sources were removed/disabled.
    if (
      !options.dryRun &&
      (previousDelivered.paths.length > 0 ||
        previousDelivered.mcp.length > 0 ||
        previousDelivered.instructions.length > 0)
    ) {
      await cleanupDeliveredForSources(previousDelivered, new Set(), new Set(), new Set());
      await saveTeamDelivered({ version: 1, paths: [], mcp: [], instructions: [] }, dataHome);
    }
    return { sourcesSynced: 0, teamItemsDelivered: 0, conflictsDetected: 0, pendingConflicts: [] };
  }

  // Scan personal store once.
  const personalNs = { skills: [''], rules: [''], agents: [''], mcp: [''], env: [''] };
  const personalBundle = await scanRepoBundle(localConfig.repo.localPath, personalNs);

  // Refresh & scan each enabled TeamAI source.
  const teamScans: Array<{ source: TeamSourceConfig; repoPath: string; bundle: ScannedBundle }> = [];
  for (const source of sources) {
    const repoPath = getTeamSourceLocalPath(source, dataHome);
    if (!(await dirExists(repoPath))) {
      log.warn(`Attached team source "${source.name}" not found at ${repoPath}. Run \`soloai team add\` or \`soloai team link-local\`.`);
      continue;
    }

    if (source.kind === 'git' && !options.dryRun && (await isGitRepo(repoPath))) {
      try {
        await pullRepo(repoPath);
      } catch (e) {
        log.warn(`Could not refresh team source "${source.name}" (using cached copy): ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    const ns = await resolveSourceNamespaces(repoPath, source);
    const bundle = await scanRepoBundle(repoPath, ns);
    teamScans.push({ source, repoPath, bundle });
  }

  // Collect all conflict candidates (same type + name present in both Personal and Team).
  const candidates: ConflictCandidate[] = [];
  const seenConflictKeys = new Set<string>();

  const registerMapConflicts = (
    personalMap: Map<string, ScannedItem>,
    teamMap: Map<string, ScannedItem>,
    sourceName: string,
  ): void => {
    for (const [name, teamItem] of teamMap) {
      const personalItem = personalMap.get(name);
      if (!personalItem) continue;
      const key = conflictKey(teamItem.type, name);
      if (seenConflictKeys.has(key)) continue;
      seenConflictKeys.add(key);
      candidates.push({
        type: teamItem.type,
        name,
        teamSource: sourceName,
        personalHash: personalItem.hash,
        teamHash: teamItem.hash,
        personalPath: personalItem.sourcePath,
        teamPath: teamItem.sourcePath,
        personalPreview: personalItem.preview,
        teamPreview: teamItem.preview,
      });
    }
  };

  for (const { source, bundle } of teamScans) {
    registerMapConflicts(personalBundle.skills, bundle.skills, source.name);
    registerMapConflicts(personalBundle.rules, bundle.rules, source.name);
    registerMapConflicts(personalBundle.agents, bundle.agents, source.name);
    registerMapConflicts(personalBundle.mcp, bundle.mcp, source.name);
    registerMapConflicts(personalBundle.env, bundle.env, source.name);
    registerMapConflicts(personalBundle.models, bundle.models, source.name);
    registerMapConflicts(personalBundle.workflows, bundle.workflows, source.name);
    registerMapConflicts(personalBundle.scorers, bundle.scorers, source.name);
    registerMapConflicts(personalBundle.hooks, bundle.hooks, source.name);
    if (source.includeCulture !== false && personalBundle.culture && bundle.culture) {
      const key = conflictKey('instructions', 'culture.md');
      if (!seenConflictKeys.has(key)) {
        seenConflictKeys.add(key);
        candidates.push({
          type: 'instructions',
          name: 'culture.md',
          teamSource: source.name,
          personalHash: personalBundle.culture.hash,
          teamHash: bundle.culture.hash,
          personalPath: personalBundle.culture.sourcePath,
          teamPath: bundle.culture.sourcePath,
          personalPreview: personalBundle.culture.preview,
          teamPreview: bundle.culture.preview,
        });
      }
    }
  }

  // Run the conflict resolver (policy default: 'ask').
  const resolved = await resolveConflicts(candidates, {
    dataHome,
    policyOverride: localConfig.conflictPolicy,
    interactive: options.interactive && !options.silent,
    dryRun: options.dryRun,
    promptChoice: options.promptChoice,
  });

  const choiceFor = (type: ConflictResourceType, name: string, hasPersonal: boolean): ConflictChoice => {
    if (!hasPersonal) return 'team';
    const decision = resolved.decisions.get(conflictKey(type, name));
    return decision?.choice ?? 'personal';
  };

  const nextDelivered: TeamDeliveredRecord = { version: 1, paths: [], mcp: [], instructions: [] };
  let teamItemsDelivered = 0;

  if (!options.dryRun) {
    const [skillDirs, ruleDirs, agentDirs, instructionTargets] = await Promise.all([
      activeToolTargetDirs(teamConfig, localConfig, 'skills'),
      activeToolTargetDirs(teamConfig, localConfig, 'rules'),
      activeToolTargetDirs(teamConfig, localConfig, 'agents'),
      activeToolTargetDirs(teamConfig, localConfig, 'claudemd'),
    ]);

    const teamWorkflowsDir = path.join(dataHome, 'team-workflows');
    const teamScorersDir = path.join(dataHome, 'team-scorers');

    for (const { source, bundle } of teamScans) {
      // 1. Skills
      for (const [name, item] of bundle.skills) {
        const choice = choiceFor('skill', name, personalBundle.skills.has(name));
        if (choice === 'personal') continue;
        const destName = choice === 'both' ? `${source.name}-${name}` : name;
        for (const { targetPath } of skillDirs) {
          const destDir = path.join(targetPath, destName);
          await deliverSkillCopy(item.sourcePath, destDir, destName);
          nextDelivered.paths.push({ source: source.name, path: destDir });
        }
        teamItemsDelivered += 1;
      }

      // 2. Rules
      for (const [name, item] of bundle.rules) {
        const choice = choiceFor('rule', name, personalBundle.rules.has(name));
        if (choice === 'personal') continue;
        const destName = choice === 'both' ? `${source.name}-${name}` : name;
        const content = item.textContent ?? await readFile(item.sourcePath, 'utf-8');
        for (const { tool, targetPath } of ruleDirs) {
          await ensureDir(targetPath);
          const ext = tool === 'cursor' ? '.mdc' : '.md';
          const destFile = path.join(targetPath, `${destName}${ext}`);
          await writeFileAtomic(destFile, content);
          nextDelivered.paths.push({ source: source.name, path: destFile });
        }
        teamItemsDelivered += 1;
      }

      // 3. Agents
      for (const [name, item] of bundle.agents) {
        const choice = choiceFor('agent', name, personalBundle.agents.has(name));
        if (choice === 'personal') continue;
        const destName = choice === 'both' ? `${source.name}-${name}` : name;
        const content = item.textContent ?? await readFile(item.sourcePath, 'utf-8');
        for (const { targetPath } of agentDirs) {
          await ensureDir(targetPath);
          const destFile = path.join(targetPath, `${destName}.md`);
          await writeFileAtomic(destFile, content);
          nextDelivered.paths.push({ source: source.name, path: destFile });
        }
        teamItemsDelivered += 1;
      }

      // 4. MCP
      for (const [name, item] of bundle.mcp) {
        const choice = choiceFor('mcp', name, personalBundle.mcp.has(name));
        if (choice === 'personal' || !item.mcpServer) continue;
        await deliverMcpEntryToTargets(teamConfig, localConfig, item.mcpServer, source.name, nextDelivered.mcp);
        teamItemsDelivered += 1;
      }

      // 5. Workflows (stored under ~/.soloai/team-workflows/)
      for (const [name, item] of bundle.workflows) {
        const choice = choiceFor('workflow', name, personalBundle.workflows.has(name));
        if (choice === 'personal') continue;
        const destName = choice === 'both' ? `${source.name}-${name}` : name;
        await ensureDir(teamWorkflowsDir);
        const st = await stat(item.sourcePath);
        if (st.isDirectory()) {
          const destDir = path.join(teamWorkflowsDir, destName);
          await rm(destDir, { recursive: true, force: true });
          await cp(item.sourcePath, destDir, { recursive: true });
          nextDelivered.paths.push({ source: source.name, path: destDir });
        } else {
          const destFile = path.join(teamWorkflowsDir, `${destName}.yaml`);
          await writeFileAtomic(destFile, item.textContent ?? await readFile(item.sourcePath, 'utf-8'));
          nextDelivered.paths.push({ source: source.name, path: destFile });
        }
        teamItemsDelivered += 1;
      }

      // 6. Scorers (stored under ~/.soloai/team-scorers/)
      for (const [name, item] of bundle.scorers) {
        const choice = choiceFor('scorer', name, personalBundle.scorers.has(name));
        if (choice === 'personal') continue;
        const destName = choice === 'both' ? `${source.name}-${name}` : name;
        await ensureDir(teamScorersDir);
        const destFile = path.join(teamScorersDir, `${destName}.md`);
        await writeFileAtomic(destFile, item.textContent ?? await readFile(item.sourcePath, 'utf-8'));
        nextDelivered.paths.push({ source: source.name, path: destFile });
        teamItemsDelivered += 1;
      }

      // 7. Team culture.md instructions (bounded block alongside personal profile.md)
      if (source.includeCulture !== false && bundle.culture) {
        const choice = choiceFor('instructions', 'culture.md', personalBundle.culture !== null);
        if (choice !== 'personal') {
          const startMarker = `<!-- [soloai:team:${source.name}:culture:start] -->`;
          const endMarker = `<!-- [soloai:team:${source.name}:culture:end] -->`;
          const body = bundle.culture.textContent ?? await readFile(bundle.culture.sourcePath, 'utf-8');
          const block = `${startMarker}\n# Team Culture (${source.name})\n\n${body.trim()}\n${endMarker}`;
          for (const { targetPath } of instructionTargets) {
            await injectClaudeMdSection(targetPath, startMarker, endMarker, block);
            nextDelivered.instructions.push({
              source: source.name,
              file: targetPath,
              startMarker,
              endMarker,
            });
          }
          teamItemsDelivered += 1;
        }
      }
    }

    // Remove any previously delivered team items that are no longer desired (e.g. switched back to personal or removed upstream).
    const keepPaths = new Set(nextDelivered.paths.map((p) => p.path));
    const keepMcp = new Set(nextDelivered.mcp.map((m) => `${m.file}::${m.serverName}`));
    const keepInst = new Set(nextDelivered.instructions.map((i) => `${i.file}::${i.startMarker}`));
    await cleanupDeliveredForSources(previousDelivered, keepPaths, keepMcp, keepInst);
    await saveTeamDelivered(nextDelivered, dataHome);
  }

  if (resolved.pending.length > 0 && !options.silent) {
    log.warn(
      `${resolved.pending.length} personal vs team conflict(s) pending resolution. `
      + 'Run `soloai conflicts resolve` or open `soloai dashboard`.',
    );
  } else if (teamItemsDelivered > 0 && !options.silent) {
    log.success(`Synced ${teamItemsDelivered} item(s) from ${teamScans.length} attached team source(s) (read-only)`);
  }

  return {
    sourcesSynced: teamScans.length,
    teamItemsDelivered,
    conflictsDetected: candidates.length,
    pendingConflicts: resolved.pending,
  };
}

// ─── CLI commands: `soloai team ...` ────────────────────────────────────────

export interface TeamAddOptions extends GlobalOptions {
  name?: string;
  provider?: string;
  role?: string;
  project?: string;
  culture?: boolean;
  sync?: boolean;
}

export async function teamAddCommand(repoInput: string, options: TeamAddOptions = {}): Promise<void> {
  const { localConfig } = await autoDetectInit(undefined, { dryRun: options.dryRun });
  const dataHome = getDataHome(localConfig);
  const alias = sanitizeSourceAlias(options.name ?? repoInput);

  const existing = localConfig.teamSources ?? [];
  if (existing.some((s) => s.name === alias)) {
    log.error(`Team source "${alias}" already exists. Pass --name <alias> or remove it first with \`soloai team remove ${alias}\`.`);
    process.exitCode = 1;
    return;
  }

  let providerParsed: ReturnType<typeof ProviderNameSchema.parse> | undefined;
  if (options.provider) {
    const parsed = ProviderNameSchema.safeParse(options.provider);
    if (!parsed.success) {
      log.error(`Unsupported provider "${options.provider}". Expected: github, gitlab, gitcode, codeup, or git.`);
      process.exitCode = 2;
      return;
    }
    providerParsed = parsed.data;
  }

  const repoUrl = normalizeTeamRepoUrl(repoInput, providerParsed);
  const targetDir = path.join(getTeamSourcesDir(dataHome), alias);

  if (options.dryRun) {
    log.info(`[dry-run] Would attach TeamAI repo "${repoUrl}" as "${alias}" (read-only) at ${targetDir}`);
    return;
  }

  await mkdir(getTeamSourcesDir(dataHome), { recursive: true });
  if (await dirExists(targetDir)) {
    await rm(targetDir, { recursive: true, force: true });
  }

  log.info(`Cloning TeamAI repo "${repoUrl}" (read-only) into ${targetDir}...`);
  await cloneRepo(repoUrl, targetDir);

  const configPath = await resolveRepoConfigPath(targetDir);
  if (!configPath) {
    log.warn(`No teamai.yaml or soloai.yaml found in ${targetDir}; attaching anyway as a plain resource directory.`);
  } else {
    try {
      const cfg = await loadTeamConfig(targetDir, null);
      if (cfg) log.info(`Detected TeamAI repo "${cfg.team}" (${path.basename(configPath)})`);
    } catch (e) {
      log.warn(`Could not parse ${path.basename(configPath)}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const projects = options.project
    ? options.project.split(',').map((p) => p.trim()).filter(Boolean)
    : undefined;

  const entry = TeamSourceConfigSchema.parse({
    name: alias,
    repo: repoUrl,
    localPath: targetDir,
    kind: 'git',
    provider: providerParsed,
    role: options.role,
    projects,
    enabled: true,
    includeCulture: options.culture !== false,
    readOnly: true,
  });

  localConfig.teamSources = [...existing, entry];
  await saveLocalConfigForScope(localConfig);
  log.success(`Attached team source "${alias}" (read-only). Personal pushes will never modify this repo.`);

  if (options.sync !== false) {
    const { pull } = await import('./pull.js');
    await pull({ ...options, force: true, interactive: true });
  }
}

export interface TeamLinkLocalOptions extends GlobalOptions {
  name?: string;
  role?: string;
  project?: string;
  culture?: boolean;
  sync?: boolean;
}

export async function teamLinkLocalCommand(
  localPathArg?: string,
  options: TeamLinkLocalOptions = {},
): Promise<void> {
  const { localConfig } = await autoDetectInit(undefined, { dryRun: options.dryRun });
  const existing = localConfig.teamSources ?? [];

  let resolvedPath = localPathArg ? path.resolve(localPathArg) : undefined;
  let inheritedRole = options.role;
  let inheritedProjects = options.project
    ? options.project.split(',').map((p) => p.trim()).filter(Boolean)
    : undefined;
  let inheritedAdditionalRoles: string[] | undefined;
  let defaultAlias = options.name;

  if (!resolvedPath) {
    const legacy = await detectLegacyTeamaiInstallation();
    if (!legacy.exists || !legacy.repoPath) {
      log.error('No existing ~/.teamai installation found. Pass a local TeamAI repo path: `soloai team link-local <path>`.');
      process.exitCode = 1;
      return;
    }
    resolvedPath = legacy.repoPath;
    inheritedRole ??= legacy.role;
    inheritedAdditionalRoles = legacy.additionalRoles;
    inheritedProjects ??= legacy.projects;
    defaultAlias ??= 'teamai';
    log.info(`Detected existing TeamAI checkout at ${resolvedPath} (read-only link)`);
  }

  if (!(await dirExists(resolvedPath))) {
    log.error(`Local TeamAI directory not found: ${resolvedPath}`);
    process.exitCode = 1;
    return;
  }

  const alias = sanitizeSourceAlias(defaultAlias ?? path.basename(resolvedPath));
  if (existing.some((s) => s.name === alias)) {
    log.error(`Team source "${alias}" already exists. Pass --name <alias> or remove it first.`);
    process.exitCode = 1;
    return;
  }

  if (options.dryRun) {
    log.info(`[dry-run] Would link local TeamAI checkout "${resolvedPath}" as "${alias}" (read-only)`);
    return;
  }

  const entry = TeamSourceConfigSchema.parse({
    name: alias,
    repo: resolvedPath,
    localPath: resolvedPath,
    kind: 'linked-local',
    role: inheritedRole,
    additionalRoles: inheritedAdditionalRoles,
    projects: inheritedProjects,
    enabled: true,
    includeCulture: options.culture !== false,
    readOnly: true,
  });

  localConfig.teamSources = [...existing, entry];
  await saveLocalConfigForScope(localConfig);
  log.success(`Linked local TeamAI repo "${alias}" -> ${resolvedPath} (read-only).`);

  if (options.sync !== false) {
    const { pull } = await import('./pull.js');
    await pull({ ...options, force: true, interactive: true });
  }
}

export async function teamListCommand(options: GlobalOptions & { json?: boolean } = {}): Promise<void> {
  const { localConfig } = await autoDetectInit(undefined, { dryRun: options.dryRun });
  const sources = localConfig.teamSources ?? [];
  const legacy = await detectLegacyTeamaiInstallation();

  if (options.json) {
    console.log(JSON.stringify({ sources, legacyTeamai: legacy }, null, 2));
    return;
  }

  if (sources.length === 0) {
    console.log('No attached TeamAI sources.');
    console.log('Attach a company TeamAI repo read-only with:');
    console.log('  soloai team add <repo-url> [--role <id>]');
    console.log('  soloai team link-local [path]');
  } else {
    console.log(`Attached TeamAI sources (${sources.length}):`);
    for (const s of sources) {
      const status = s.enabled === false ? 'disabled' : 'enabled';
      const roleInfo = s.role ? `, role: ${s.role}` : '';
      const projInfo = s.projects?.length ? `, projects: ${s.projects.join(',')}` : '';
      console.log(`  - ${s.name} [${s.kind}, ${status}, read-only${roleInfo}${projInfo}]`);
      console.log(`    repo: ${s.repo}`);
      if (s.localPath) console.log(`    path: ${s.localPath}`);
    }
  }

  if (legacy.exists) {
    console.log('');
    console.log(`Native TeamAI detected at ${legacy.homeDir}${legacy.repoPath ? ` (repo: ${legacy.repoPath})` : ''}.`);
    const alreadyLinked = sources.some((s) => s.localPath && legacy.repoPath && path.resolve(s.localPath) === path.resolve(legacy.repoPath));
    if (!alreadyLinked && legacy.repoPath) {
      console.log('  Tip: Run `soloai team link-local` to manage its resources alongside your personal config.');
    }
  }
}

export async function teamRemoveCommand(name: string, options: GlobalOptions = {}): Promise<void> {
  const { localConfig } = await autoDetectInit(undefined, { dryRun: options.dryRun });
  const dataHome = getDataHome(localConfig);
  const sources = localConfig.teamSources ?? [];
  const target = sources.find((s) => s.name === name);
  if (!target) {
    log.error(`Team source "${name}" not found. Run \`soloai team list\`.`);
    process.exitCode = 1;
    return;
  }

  if (options.dryRun) {
    log.info(`[dry-run] Would remove team source "${name}" and clean up its delivered copies`);
    return;
  }

  localConfig.teamSources = sources.filter((s) => s.name !== name);
  await saveLocalConfigForScope(localConfig);

  // Only delete SoloAI-managed clone directory; never touch a linked-local checkout.
  if (target.kind === 'git') {
    const cloneDir = getTeamSourceLocalPath(target, dataHome);
    const managedRoot = getTeamSourcesDir(dataHome);
    if (path.resolve(cloneDir).startsWith(path.resolve(managedRoot) + path.sep)) {
      await rm(cloneDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  log.success(`Removed team source "${name}". Syncing to clean up its delivered copies...`);
  const { pull } = await import('./pull.js');
  await pull({ ...options, force: true, interactive: false });
}

export async function teamSetEnabledCommand(
  name: string,
  enabled: boolean,
  options: GlobalOptions = {},
): Promise<void> {
  const { localConfig } = await autoDetectInit(undefined, { dryRun: options.dryRun });
  const sources = localConfig.teamSources ?? [];
  const target = sources.find((s) => s.name === name);
  if (!target) {
    log.error(`Team source "${name}" not found. Run \`soloai team list\`.`);
    process.exitCode = 1;
    return;
  }
  if (options.dryRun) {
    log.info(`[dry-run] Would ${enabled ? 'enable' : 'disable'} team source "${name}"`);
    return;
  }
  target.enabled = enabled;
  await saveLocalConfigForScope(localConfig);
  log.success(`${enabled ? 'Enabled' : 'Disabled'} team source "${name}".`);

  const { pull } = await import('./pull.js');
  await pull({ ...options, force: true, interactive: false });
}
