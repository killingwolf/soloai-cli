import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { gitTracking, gitTracks, realFilePath } from './git-exclude.js';
import { judgeSoloaiOnlyCodexHooks } from './hooks.js';
import { holdsOnlyInstructionBlocks, resolveInstructionTargets } from './instruction-targets.js';
import { installOf, locate, ownOf } from './locate.js';
import { findMcpGitExcludes } from './mcp-git-exclude.js';
import { judgeSoloaiOnlyMcpConfigs, opencodeV1Servers } from './mcp-reconcile.js';
import { opencodeDeliversThroughPlugin } from './opencode-hooks.js';
import { opencodeContextReference, readOpencodeInstructionList, reconcileOpencodeInstructionSet } from './resources/opencode-config.js';
import { RulesHandler } from './resources/rules.js';
import { resolveBaseDir, type LocalConfig, type SoloaiConfig } from './types.js';
import { isJsonObject, type JsonValue } from '@soloai/shared/json';
import { readFileSafe } from './utils/fs.js';

// ─── soloai-only files (#915) ─────────────────────────────────
//
//  A shared config file soloai writes entries into, in a project, that holds
//  nothing but soloai's entries: no other top-level key, and every entry one
//  soloai owns. While git does not track it, pull lists it in soloai's
//  `delivered` git exclude block; once it holds anything else, it is the
//  member's too, and git sees it again. Files: the project MCP configs with no
//  per-member alternative (judgeSoloaiOnlyMcpConfigs), `.codex/hooks.json` and
//  a Codex instance's (judgeSoloaiOnlyCodexHooks), internal Claude instruction files, and OpenCode's
//  `.opencode/opencode.json`.

/**
 * How a shared file soloai writes entries into stands:
 * - `soloai-only`: untracked, and holds only soloai's entries;
 * - `mixed`: untracked, and holds something soloai does not own, or does not parse;
 * - `tracked`: git tracks it, whatever it holds;
 * - `unknown`: git could not say whether it tracks it.
 */
export type SoloaiOnlyState = 'soloai-only' | 'mixed' | 'tracked' | 'unknown';

export interface SharedFileJudgement {
  /** Absolute, as soloai writes it. */
  file: string;
  state: SoloaiOnlyState;
  /** `unknown`: what git said. */
  error?: string;
}

/**
 * Every shared file of this project scope that soloai writes entries into and
 * that exists and holds anything, judged. Run after the MCP and hook
 * reconciles: their adoption of unrecorded entries equal to a team render
 * (#993) is what makes a file written before an upgrade, or before its record
 * was lost, soloai-only. Read-only.
 */
export async function judgeSoloaiOnlyFiles(teamConfig: SoloaiConfig, localConfig: LocalConfig): Promise<SharedFileJudgement[]> {
  if (localConfig.scope !== 'project') return [];

  const verdicts = [
    ...await judgeSoloaiOnlyMcpConfigs(teamConfig, localConfig),
    ...await judgeInternalClaudeInstructions(teamConfig, localConfig),
    ...await judgeSoloaiOnlyCodexHooks(teamConfig, localConfig),
    ...[await judgeOpencodeInstructions(teamConfig, localConfig)].filter((verdict) => verdict !== null),
  ];

  // One file judged twice (a team mapping two writers to it) is soloai-only only if both say so.
  const byFile = new Map<string, boolean>();

  for (const { file, soloaiOnly } of verdicts) byFile.set(file, (byFile.get(file) ?? true) && soloaiOnly);
  const judged: SharedFileJudgement[] = [];

  for (const [file, soloaiOnly] of byFile) {
    const tracking = await gitTracks(file);

    if (tracking.kind === 'unknown') {
      if ((await gitTracking(file)).kind !== 'outside-repo') judged.push({ file, state: 'unknown', error: tracking.error });
    } else judged.push({ file, state: tracking.kind === 'tracked' ? 'tracked' : soloaiOnly ? 'soloai-only' : 'mixed' });
  }

  return judged;
}

/** Internal Claude tools share CLAUDE.md with member text, so only block-only copies are excluded. */
async function judgeInternalClaudeInstructions(teamConfig: SoloaiConfig, localConfig: LocalConfig): Promise<Array<{ file: string; soloaiOnly: boolean }>> {
  const { targets } = await resolveInstructionTargets(teamConfig, localConfig);
  const files = targets.filter((target) => target.tools.some((tool) => tool === 'claude-internal' || tool === 'tclaude'));
  const verdicts = [];

  for (const target of files) {
    if (await readFileSafe(target.path) === null) continue;
    verdicts.push({ file: target.path, soloaiOnly: await holdsOnlyInstructionBlocks(target.path) });
  }

  return verdicts;
}

/**
 * The real paths of those of `files` that soloai's `mcp-exclude` block keeps
 * out of git whatever they hold, as they hold a value soloai resolved (#882):
 * leaving the `delivered` block does not make them visible.
 */
export async function keptOutByMcpExclude(files: readonly string[]): Promise<Set<string>> {
  const blocks = await findMcpGitExcludes(files.map((file) => path.dirname(file)));
  const listed = [...blocks.values()].flat().flatMap(({ files: protectedFiles }) => protectedFiles);

  return new Set(await Promise.all(listed.map((file) => realFilePath(file))));
}

/** The notice of a listed soloai-only file that now holds something soloai does not own. */
export async function describeNoLongerSoloaiOnly(file: string, projectRoot: string): Promise<string> {
  return `${await shownPath(file, projectRoot)} now holds entries soloai does not own, so git can see it.`;
}

/**
 * The failure for a shared file git could not say it tracks (`unknown`):
 * `kept`, its line from the last pull stays; else it has none.
 */
export async function describeUnknownTracking(judgement: SharedFileJudgement, projectRoot: string, kept: boolean): Promise<string> {
  const shown = await shownPath(judgement.file, projectRoot);

  return `git could not say whether it tracks ${shown}: ${judgement.error ?? 'git failed'}. `
    + (kept ? 'soloai keeps its git exclude line as the last pull left it. ' : 'soloai cannot tell whether to keep it out of git. ')
    + 'Fix the repository, then run `soloai pull` again.';
}

/** `file` from the project root when it is inside it, else its real path. */
async function shownPath(file: string, projectRoot: string): Promise<string> {
  const [real, root] = await Promise.all([realFilePath(file), realFilePath(projectRoot)]);
  const rel = path.relative(root, real);

  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : real;
}

/**
 * OpenCode's `.opencode/opencode.json` in this project, and which of its
 * `instructions` entries are soloai's: equal to the ones soloai writes there
 * (the rules glob of `opencodeInstructionsTarget`, and the `soloai-context`
 * entry). There is no record of them; equality is the proof. Null when
 * OpenCode gets no rules here.
 */
async function opencodeInstructionEntries(
  teamConfig: SoloaiConfig,
  localConfig: LocalConfig,
): Promise<{ file: string; ours: (entry: JsonValue) => boolean } | null> {
  const target = await new RulesHandler().opencodeInstructionsTarget(teamConfig, localConfig, []);

  if (target === null) return null;
  const file = target.configFile;
  const contextFile = ownOf(await locate('opencode', 'blocks', installOf(teamConfig, localConfig)))?.path;
  const context = contextFile ? opencodeContextReference(contextFile, 'project', resolveBaseDir(localConfig)) : null;

  return {
    file,
    ours: (entry) => {
      const glob = z.string().safeParse(entry);

      return glob.success && (target.owns(glob.data) || (context?.config === file && glob.data === context.entry));
    },
  };
}

/**
 * On OpenCode V2 with soloai's plugin (#915): take soloai's `instructions`
 * entries out of `.opencode/opencode.json` when git does not track it, and
 * delete the file when it held nothing else; the plugin adds the team
 * instructions and rules, and V2 would apply the entries as well. The member's entries and keys stay. A file
 * git tracks is left (`opencodeV1Leftovers`). Run after the pull reconciled
 * the plugin. What it did or, with `dryRun`, would do; null for nothing.
 */
export async function retireOpencodeV1Instructions(
  teamConfig: SoloaiConfig,
  localConfig: LocalConfig,
  dryRun: boolean,
): Promise<string | null> {
  if (!await opencodeDeliversThroughPlugin(teamConfig, localConfig)) return null;
  const verdict = await judgeOpencodeInstructions(teamConfig, localConfig);

  if (!verdict || (await gitTracks(verdict.file, 'entry')).kind !== 'untracked') return null;
  const outcome = 'as soloai\'s plugin adds the team instructions and rules on OpenCode V2, which would otherwise load them twice.';

  if (verdict.soloaiOnly) {
    if (!dryRun) await fs.promises.rm(verdict.file, { force: true });

    return `${dryRun ? 'Would delete' : 'Deleted'} ${verdict.file}: it held only soloai's \`instructions\` entries, ${outcome}`;
  }

  const entries = await opencodeInstructionEntries(teamConfig, localConfig);
  const ours = ((await readOpencodeInstructionList(verdict.file)) ?? []).filter((entry): entry is string => entries?.ours(entry) === true);

  if (!entries || ours.length === 0) return null;

  if (!dryRun && !await reconcileOpencodeInstructionSet(verdict.file, [], entries.ours, 'team instructions')) return null;

  return `${dryRun ? 'Would take' : 'Took'} soloai's \`instructions\` entries (${ours.join(', ')}) out of ${verdict.file}, ${outcome}`;
}

/**
 * On OpenCode V2 with soloai's plugin (#915): the project's opencode.json
 * files that still hold the entries soloai wrote for OpenCode V1, as git
 * tracks them (or a pull cannot edit them), so a pull left them. Read-only,
 * for doctor.
 */
export async function opencodeV1Leftovers(teamConfig: SoloaiConfig, localConfig: LocalConfig): Promise<Array<{ file: string; entries: string[] }>> {
  if (!await opencodeDeliversThroughPlugin(teamConfig, localConfig)) return [];
  const left: Array<{ file: string; entries: string[] }> = [];
  const servers = await opencodeV1Servers(teamConfig, localConfig);

  if (servers) left.push({ file: servers.file, entries: servers.names });
  const instructions = await opencodeInstructionEntries(teamConfig, localConfig);
  const listed = instructions && await readOpencodeInstructionList(instructions.file);
  const ours = (listed ?? []).filter((entry): entry is string => instructions?.ours(entry) === true);

  if (instructions && ours.length > 0) left.push({ file: instructions.file, entries: ours });

  return left;
}

/**
 * OpenCode's `.opencode/opencode.json`, when it exists and holds anything,
 * and whether it holds only soloai's `instructions` (`opencodeInstructionEntries`),
 * at least one, and no other top-level key. A symlink is the member's.
 */
async function judgeOpencodeInstructions(teamConfig: SoloaiConfig, localConfig: LocalConfig): Promise<{ file: string; soloaiOnly: boolean } | null> {
  const entries = await opencodeInstructionEntries(teamConfig, localConfig);

  if (entries === null) return null;
  const { file, ours } = entries;

  if (!(await fs.promises.lstat(file).catch(() => null))?.isFile()) return null;
  const raw = await readFileSafe(file);

  if (raw === null || raw.trim() === '') return null;
  let data: JsonValue;

  try {
    data = JSON.parse(raw);
  } catch {
    return { file, soloaiOnly: false };
  }

  if (!isJsonObject(data)) return { file, soloaiOnly: false };
  const { instructions, ...others } = data;

  if (Object.keys(others).length > 0) return { file, soloaiOnly: false };

  if (instructions === undefined) return null;

  return { file, soloaiOnly: Array.isArray(instructions) && instructions.length > 0 && instructions.every(ours) };
}
