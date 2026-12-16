import path from 'node:path';
import { ensureDir, writeFile, pathExists } from './utils/fs.js';
import { log } from '@soloai/shared/log';
import { getCurrentVersion, packageRoot } from './package-info.js';
import { renderRuleForTool, ruleFileExtensionForTool } from './resources/rule-format.js';
import type { SoloaiConfig, LocalConfig } from './types.js';
import { installOf, locate, ownOf, writable, type Install } from './locate.js';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import type { DeliveryRecorder } from './git-exclude-delivered.js';
import { recordDelivered, type DeliveryLedger } from './resources/delivered-copies.js';
import { RESOURCE_LAYOUTS, Resources, type ShippedFile, type SoloaiLayer } from './resources/resolver.js';
import { FolderFiles, type FolderFile } from './resources/folder-files.js';
import { InheritedFolders, type Inheritance } from './resources/inherited-folders.js';
import { RuleFolders } from './resources/rule-folders.js';
import { warnOnce } from './utils/warn-once.js';
import { DefaultFolders } from './default-folders.js';

/** The marker of a rule folder, as the rule layout names it. */
const RULE_MARKER = RESOURCE_LAYOUTS.rules.marker;

// ─── Built-in rules deployment ──────────────────────────
//
//  CLI ships with built-in rules that guide AI tool behavior, deployed
//  automatically on each `soloai pull`.
//
//  The recall rule is the folder rules/soloai-recall/ in the package
//  (#1787), which a team replaces with its own at the root of the team
//  repo. It instructs the AI to proactively search the team
//  knowledge base (via the `soloai-recall` subagent or `soloai recall`)
//  before starting a task — this replaced the old passive auto-recall
//  PostToolUse hook, which fired implicitly on every Bash/Grep/WebSearch/
//  WebFetch call but added noise without the benefit of the subagent's
//  codebase-graph drill-down and compact structured output.
//

/** Names of CLI built-in rules. Used by push to exclude them from team repo push. */
export const BUILTIN_RULE_NAMES = new Set<string>(['soloai-recall']);

/** Names of previously deployed rules that should be cleaned up. */
export const LEGACY_RULE_NAMES: string[] = [];

/**
 * The rule file a pull writes the culture, claudemd and recall blocks into
 * for tools whose rules directory is their instruction target (#945).
 */
export const SOLOAI_CONTEXT_RULE_NAME = 'soloai-context';

/**
 * Names that scanLocalForPush and stale-cleanup should skip.
 * Includes both current built-in rules and legacy rules (being cleaned up).
 */
export const EXCLUDED_RULE_NAMES = new Set<string>([
    ...BUILTIN_RULE_NAMES,
    ...LEGACY_RULE_NAMES,
    SOLOAI_CONTEXT_RULE_NAME,
]);

/**
 * Deploy CLI built-in rules to all configured AI tool rules directories.
 *
 * Also cleans up legacy built-in rules that are no longer deployed.
 *
 * @returns Number of tool directories that received built-in rules.
 */
export async function deployBuiltinRules(
    teamConfig: SoloaiConfig,
    localConfig?: LocalConfig,
    options?: {
        skipRecall?: boolean; recorder?: DeliveryRecorder; dryRun?: boolean;
        /** Gets each tool that did not take every built-in rule (`DeliveryLedger.toolsMissingRules`). */
        toolsMissingRules?: Set<string>;
        /** Records each copy of a team's replacement (#1787); soloai's own copies are known by `isDeployedRecallRule`. */
        ledger?: DeliveryLedger;
    },
): Promise<number> {
    const install: Install = localConfig === undefined
        ? { toolPaths: teamConfig.toolPaths, agents: {}, toolRoots: {}, gitExclude: false, scope: 'user' }
        : installOf(teamConfig, localConfig);

    let deployed = 0;

    const recall = options?.skipRecall ? null : await recallTexts(teamConfig.language, localConfig?.repo.localPath);

    const builtinRules: Array<{ name: string; content: string; replaced: boolean }> = recall === null ? [] : [
        { name: RECALL_RULE_NAME, content: recall.rule, replaced: recall.replaced },
    ];

    for (const tool of Object.keys(install.toolPaths)) {
        const location = await locate(tool, 'rules', install);

        if (ownOf(location)?.kind !== 'dir') continue;
        const own = writable(location);

        if (own === null) {
            log.debug(`Skipping built-in rules for ${tool}: tool not installed`);
            continue;
        }

        const rulesDir = own.path;

        if (!await pathExists(rulesDir)) continue;

        // A dry run writes nothing: it reports where each rule would land (#915).
        if (options?.dryRun) {
            const ext = ruleFileExtensionForTool(tool);

            for (const rule of builtinRules) options.recorder?.report('builtin', path.join(rulesDir, `${rule.name}${ext}`));
            deployed++;
            continue;
        }

        try {
            await ensureDir(rulesDir);

            // Deploy current built-in rules in each tool's own rules format
            // (`.mdc` for Cursor, Kiro's and Qoder's frontmatter, …); a tool
            // without one gets the canonical `.md`.
            const ext = ruleFileExtensionForTool(tool);

            for (const rule of builtinRules) {
                const destFile = path.join(rulesDir, `${rule.name}${ext}`);
                const content = renderRuleForTool(tool, rule.content);
                await writeFile(destFile, content);
                options?.recorder?.report('builtin', destFile);

                if (rule.replaced && options?.ledger) await recordDelivered(options.ledger.hashes, destFile);
                log.debug(`Deployed built-in rule ${rule.name} → ${tool}`);

                // Drop the `.md` copy an older layout left in an `.mdc` rules dir.
                if (ext !== '.md') {
                    try {
                        await fs.unlink(path.join(rulesDir, `${rule.name}.md`));
                        log.debug(`Removed legacy .md built-in rule ${rule.name} from ${tool}`);
                    } catch {
                        // File doesn't exist — that's fine
                    }
                }
            }

            // Clean up legacy rules no longer deployed (both extensions)
            for (const legacyName of LEGACY_RULE_NAMES) {
                for (const legacyExt of new Set<string>([ext, '.md'])) {
                    const legacyFile = path.join(rulesDir, `${legacyName}${legacyExt}`);

                    try {
                        await fs.unlink(legacyFile);
                        log.debug(`Removed legacy built-in rule ${legacyName} from ${tool}`);
                    } catch {
                        // File doesn't exist — that's fine
                    }
                }
            }

            deployed++;
        } catch (e) {
            options?.recorder?.failed('builtin');
            options?.toolsMissingRules?.add(tool);
            log.error(`Failed to deploy built-in rules to ${tool}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    return deployed;
}

// ─── Rule content ──────────────────────────────────────

/**
 * SHA-256 of every `soloai-recall` rule body a soloai version deployed, newest
 * first (from `git log origin/main -- src/builtin-rules.ts
 * rules/soloai-recall/`). soloai's bodies are not in the delivery ledger, so
 * these hashes are what proves a copy in a Codex legacy rules dir unedited.
 * Add the new hash when either deployed body changes (`RULE.md`, the
 * historical bilingual text, or `RULE.en.md`, #1014): a team `toolPaths` that
 * still names such a dir keeps receiving the current body. A team
 * replacement's copies are recognised through the delivery ledger instead.
 */
const DEPLOYED_RECALL_RULE_HASHES = new Set<string>([
    '37d1a34f733bfb15e291b08bd17951f2764b91047117d1b2c396e7d01c67c038',
    '9fbe3cc0b5bd39b9418ab2672a38cac831f2d4a3ab31ad539ce4de51d0bcab7f',
    '564b9e8369fbc0009580f0174af119144da6b07ee4e1030f75bc5a03e9c60015',
    '11698b506859049b7dc7ceb7ea149c371ae42dfc0db9a512763d9295f4af480e',
    '37af125211b657cb81d5d3b11ef1c3a1daaa38d3f3323255258033c18ebd03d8',
    '6ef190b7ac41d95357dc3de82791c4cea97203409972a53f6cbae21fe23b4f33',
    'c15adbb1b6d9a96ebe71eed179edbe150ea840505169068af8ae3b79429a83f6',
    '0c9fc1c9c026f5625f42062e8116bc6f8985a6177ecc5ed7328a74159b2ba525',
    '168278feb1a0b5d936497bc8e29cc5652dc472b69ddaba3ee9737fff90bb2c91',
    '1929d8f639410e94315450548ab4a063cce0ace9415e48f0444666d8bc33c680',
    'ed52f7cd1c2baa891e83b285bd5dd1347a2e7b31b613b1b2843fdaea6ff0d140',
]);

/**
 * True when `content` is the `soloai-recall` rule exactly as some soloai
 * version deployed it. A member's edit since the last pull that wrote the
 * file makes it false, so the copy is kept.
 */
export function isDeployedRecallRule(content: string): boolean {
    return DEPLOYED_RECALL_RULE_HASHES.has(crypto.createHash('sha256').update(content).digest('hex'));
}

/** soloai's recall rule, which a team replaces with a folder of this name at the root of `rules/` (#1787). */
export const RECALL_RULE_NAME = 'soloai-recall';

/** soloai's rules, the bottom layer of the rules resolver: its package's `rules/soloai-recall/` (#1787). */
const SOLOAI_RULES: SoloaiLayer<ShippedFile> = { root: packageRoot(), read: (file) => file };

/** The recall rule and blocks for one language, as pull writes them: the rule ending in one newline, each block's body without its markers. */
export interface RecallTexts {
    readonly rule: string;
    readonly block: string;
    readonly directBlock: string;
    /** The team's replacement, not soloai's folder. */
    readonly replaced: boolean;
}

/** soloai's recall rule as a default folder, whose texts and the lines they keep `DefaultFolders` holds. */
const RECALL_DEFAULT = { kind: 'rules', name: RECALL_RULE_NAME } as const;

/** A recall folder: where it is, its path from its repo's root as pull names it, and whether it is the team's. */
export interface RecallFolder {
    readonly dir: string;
    readonly path: string;
    readonly team: boolean;
}

/** soloai's recall folder, in its package. */
const SOLOAI_RECALL: RecallFolder = { dir: path.join(SOLOAI_RULES.root, 'rules', RECALL_RULE_NAME), path: `rules/${RECALL_RULE_NAME}/`, team: false };

/** The recall folder that applies with the team repo at `repoPath`: the team's `rules/soloai-recall/` folder at its root, else soloai's. */
async function recallFolder(repoPath: string | undefined): Promise<RecallFolder> {
    const tree = { team: repoPath === undefined ? undefined : { root: repoPath, namespaces: async () => [] }, soloai: SOLOAI_RULES };
    const resolution = await Resources.resolve(RESOURCE_LAYOUTS.rules, RECALL_RULE_NAME, tree);
    const item = resolution.kind === 'resolved' ? resolution.item : null;

    // Only a folder replaces it; a rules/soloai-recall.md is a rule like any other.
    return item !== null && item.layer !== 'soloai' && item.source.kind === 'folder' ? { dir: item.source.full, path: item.source.path, team: true } : SOLOAI_RECALL;
}

/** The text of each file a recall folder gives, by its path in it, with the team files that replace nothing; or why it cannot be read. */
type RecallFiles =
    | { readonly kind: 'files'; readonly files: readonly FolderFile[]; readonly texts: ReadonlyMap<string, string>; readonly strays: readonly string[]; readonly inheritance: Inheritance | null }
    | { readonly kind: 'invalid'; readonly problem: string };

/**
 * The files `folder` gives: soloai's as they are, or the team's over soloai's, file by file (`InheritedFolders`). Like
 * every team folder, it holds only files soloai can read, never links (common rule 7): a link could put any file of the
 * member's machine in the recall block.
 */
async function recallFiles(folder: RecallFolder): Promise<RecallFiles> {
    const [own, soloai] = await Promise.all([FolderFiles.read(folder.dir), folder.team ? FolderFiles.read(SOLOAI_RECALL.dir) : null]);

    if (own.kind === 'invalid') return { kind: 'invalid', problem: own.problems.map((problem) => `${folder.path}${FolderFiles.describe(problem)}`).join(', ') };

    if (soloai?.kind === 'invalid') throw new Error(`soloai's ${RECALL_RULE_NAME} folder cannot be read in ${SOLOAI_RULES.root}; reinstall soloai.`);
    const merged = soloai === null ? { files: own.files.map((file) => ({ ...file, layer: 'team' as const })), strays: [] } : InheritedFolders.merge({ team: own.files, soloai: soloai.files, marker: RULE_MARKER ?? '' });

    return {
        kind: 'files',
        files: merged.files,
        texts: new Map(merged.files.map((file) => [file.path, FolderFiles.text(file.bytes.toString('utf8'))])),
        strays: merged.strays,
        inheritance: soloai === null ? null : InheritedFolders.inheritanceOf(merged, getCurrentVersion()),
    };
}

/** The recall texts `files` give for `language`, or why they break the contract `DefaultFolders` holds for it. */
async function readRecallTexts(folder: RecallFolder, files: Extract<RecallFiles, { kind: 'files' }>, language: SoloaiConfig['language']): Promise<{ ok: true; texts: RecallTexts } | { ok: false; problem: string }> {
    const read = await DefaultFolders.read(RECALL_DEFAULT, files.files);

    if (!read.ok) return { ok: false, problem: read.problems.join('; ') };
    const recall = read.folder;
    const variant = recall.text('RULE', language);

    const rule = RuleFolders.composeText({
        rule: { name: RECALL_RULE_NAME, type: 'rules', sourcePath: path.join(folder.dir, RULE_MARKER ?? ''), relativePath: `${folder.path}${RULE_MARKER}`, folder: true },
        base: recall.text('RULE', undefined).render({}),
        variant: variant.language === null ? null : { name: variant.file, content: variant.render({}) },
    });

    return { ok: true, texts: { rule, block: recall.text('block', language).render({}), directBlock: recall.text('block-direct', language).render({}), replaced: folder.team } };
}

/** The recall texts that apply, soloai's folder, and the team's `rules/soloai-recall/` folder: in force, or refused with what pull prints. */
export interface RecallResolution {
    readonly texts: RecallTexts;
    readonly soloai: RecallFolder;
    readonly team:
        /** `files`: the paths of every file the team's folder and soloai's give together. */
        | { readonly kind: 'replaces'; readonly folder: RecallFolder; readonly files: readonly string[]; readonly inheritance: Inheritance | null }
        | { readonly kind: 'refused'; readonly folder: RecallFolder; readonly message: string }
        | null;
    /** What pull warns about each file of the team's folder that replaces no file of soloai's, and `review --branch` fails. */
    readonly strays: readonly string[];
}

/**
 * The recall rule and blocks for `language` with the team repo at `repoPath` (#1787): its `rules/soloai-recall/`
 * folder over soloai's when the result keeps the contract (`DefaultFolders`), else soloai's.
 */
export async function resolveRecall(language: SoloaiConfig['language'], repoPath?: string): Promise<RecallResolution> {
    const folder = await recallFolder(repoPath);
    let refused: RecallResolution['team'] = null;
    let strays: string[] = [];

    if (folder.team) {
        const files = await recallFiles(folder);
        const read = files.kind === 'files' ? await readRecallTexts(folder, files, language) : { ok: false as const, problem: files.problem };
        strays = files.kind === 'files' ? files.strays.map((file) => InheritedFolders.strayMessage(folder.path, file)) : [];

        if (read.ok && files.kind === 'files') return { texts: read.texts, soloai: SOLOAI_RECALL, team: { kind: 'replaces', folder, files: [...files.texts.keys()], inheritance: files.inheritance }, strays };
        refused = { kind: 'refused', folder, message: `${folder.path} is not used, so soloai's recall rule stays in force: ${read.ok ? `${folder.path} cannot be read` : read.problem}. Fix the folder in the team repo.` };
    }

    const own = await recallFiles(SOLOAI_RECALL);
    const read = own.kind === 'files' ? await readRecallTexts(SOLOAI_RECALL, own, language) : null;

    if (read === null || !read.ok) throw new Error(`soloai's ${RECALL_RULE_NAME} folder cannot be read in ${SOLOAI_RULES.root}; reinstall soloai.`);

    return { texts: read.texts, soloai: SOLOAI_RECALL, team: refused, strays };
}

/** The recall texts `resolveRecall` finds, naming the team's refused folder once. */
export async function recallTexts(language: SoloaiConfig['language'], repoPath?: string): Promise<RecallTexts> {
    const recall = await resolveRecall(language, repoPath);

    for (const message of recall.strays) warnOnce(message);

    if (recall.team?.kind === 'refused') warnOnce(recall.team.message);

    return recall.texts;
}
