/**
 * Team env by directory (#1018): a process started in a directory gets the
 * env of the scope that governs that directory, the way `resolveConfigForDir`
 * resolves it, and nothing records a machine-wide "active project".
 *
 * Each project pull records its scope in a registry under `~/.soloai`, keyed
 * the way detection keys it: the git common directory, shared by a checkout
 * and all of its worktrees, or the directory itself outside git. A shell
 * profile block sources one loader script, which looks the shell's directory
 * up in that registry and loads the matching env.sh. Several projects open at
 * once each get their own env, and a pull never rewrites the profile to switch
 * between them.
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { hasUserScopeInstall, loadLocalConfig, loadTeamConfig } from '../config.js';
import { acquireLock, releaseLock } from '../update.js';
import { getDataHome, getSoloaiHome, getSoloaiHomeDir, type LocalConfig } from '../types.js';
import { pathExists, readFileIfExists, readFileSafe, writeFileAtomic } from '../utils/fs.js';
import { gitCommonDir, nearestGitEntry } from '../utils/git.js';
import { log } from '@soloai/shared/log';
import { projectsRootDir } from '../utils/partition.js';
import { isWindowsFormPath, shellQuoteValue } from '../utils/shell-profile.js';

/** The script the shell profile block sources. */
export function envLoaderPath(): string {
  return path.join(getSoloaiHomeDir(), 'env-loader.sh');
}

/** The BASH_ENV `soloai env exec` gives a command when the member has their own (env-exec.ts). */
export function envExecBashEnvPath(): string {
  return path.join(getSoloaiHomeDir(), 'env-exec-bash-env.sh');
}

/**
 * bash sources BASH_ENV after `soloai env exec` set the team env, so this one
 * sources the member's own, then puts back each team key as the command
 * started with it, its value or its absence: the team env wins a key both set,
 * as in the loader. A nested bash does the same with what it started with.
 */
/** On Windows, the member's file may set another spelling of a team key: only the team's stays (`__soloai_env_spellings`). */
const ENV_EXEC_WINDOWS_SPELLINGS = `IFS='
'
for __soloai_k in $(compgen -v | command -p awk -v __soloai_exec_keys="\${__SOLOAI_ENV_EXEC_KEYS-}" '
  BEGIN { n = split(__soloai_exec_keys, team, " "); for (i = 1; i <= n; i++) { wanted[toupper(team[i])] = 1; kept[team[i]] = 1 } }
  (toupper($0) in wanted) && !($0 in kept)'); do unset "$__soloai_k"; done`;

/** Shared by the loader and the env exec BASH_ENV: clears the attributes that would change a team value. */
const ENV_PLAIN = `# Clear the attributes of $1 that change a value assigned to it (integer,
# lowercase, uppercase), so a loaded file's value arrives as written, and save
# them for \`__soloai_env_restore\`. bash before 4.2 cannot change a global's
# attributes from a function, so the variable goes: its value and export are saved.
__soloai_env_plain() {
  if [ -n "\${ZSH_VERSION-}" ]; then
    __soloai_decl=$(typeset -p "$1" 2>/dev/null)
  else
    __soloai_decl=$(declare -p "$1" 2>/dev/null)
  fi
  __soloai_decl=\${__soloai_decl%% "$1"*} __soloai_attrs=
  for __soloai_a in i l u; do
    case $__soloai_decl in *" -"*"$__soloai_a"*) __soloai_attrs=$__soloai_attrs$__soloai_a ;; esac
  done
  [ -n "$__soloai_attrs" ] || return 0
  eval "__SOLOAI_ENV_ATTR_$1=$__soloai_attrs"
  if [ -n "\${ZSH_VERSION-}" ]; then typeset -g +i +l +u "$1"
  elif __soloai_env_global_attrs; then declare -g +i +l +u "$1"
  else unset "$1"; fi
}

__soloai_env_global_attrs() {
  [ "\${BASH_VERSINFO[0]}" -gt 4 ] || { [ "\${BASH_VERSINFO[0]}" = 4 ] && [ "\${BASH_VERSINFO[1]}" -ge 2 ]; }
}`;

function envExecBashEnvScript(windows: boolean): string {
  return `# DO NOT EDIT: written by soloai. The BASH_ENV of a command run with
# \`soloai env exec\`: sources the member's own, the team env winning a key both set.
__soloai_exec_ifs_set=\${IFS+1} __soloai_exec_ifs=\${IFS-}
IFS=' '
for __soloai_k in \${__SOLOAI_ENV_EXEC_KEYS-}; do eval "__soloai_exec_$__soloai_k=\\\${$__soloai_k-} __soloai_exec_set_$__soloai_k=\\\${$__soloai_k+1}"; done
if [ -n "$__soloai_exec_ifs_set" ]; then IFS=$__soloai_exec_ifs; else unset IFS; fi
# The member's file runs with BASH_ENV naming it, as bash would run it.
if [ -n "\${__SOLOAI_ENV_EXEC_BASH_ENV-}" ] && [ -f "$__SOLOAI_ENV_EXEC_BASH_ENV" ]; then
  __soloai_exec_self=\${BASH_ENV-} __soloai_exec_member=$__SOLOAI_ENV_EXEC_BASH_ENV
  BASH_ENV=$__soloai_exec_member
  . "$__soloai_exec_member"
  # A BASH_ENV the member's file sets is theirs to chain: a nested bash still runs this first.
  if [ "\${BASH_ENV-}" != "$__soloai_exec_member" ]; then export __SOLOAI_ENV_EXEC_BASH_ENV="\${BASH_ENV-}"; fi
  export BASH_ENV="$__soloai_exec_self"
  unset __soloai_exec_self __soloai_exec_member
fi
${ENV_PLAIN}
__soloai_exec_ifs_set=\${IFS+1} __soloai_exec_ifs=\${IFS-}
IFS=' '
for __soloai_k in \${__SOLOAI_ENV_EXEC_KEYS-}; do
  if eval "[ -n \\"\\$__soloai_exec_set_$__soloai_k\\" ]"; then
    __soloai_env_plain "$__soloai_k"
    unset "__SOLOAI_ENV_ATTR_$__soloai_k"
    eval "export $__soloai_k=\\"\\$__soloai_exec_$__soloai_k\\""
  else unset "$__soloai_k"; fi
  unset "__soloai_exec_$__soloai_k" "__soloai_exec_set_$__soloai_k"
done
${windows ? `${ENV_EXEC_WINDOWS_SPELLINGS}\n` : ''}if [ -n "$__soloai_exec_ifs_set" ]; then IFS=$__soloai_exec_ifs; else unset IFS; fi
:
`;
}

/** Write it, unless it already says the same; answers its path in the form bash reads it. */
export async function writeEnvExecBashEnv(): Promise<string> {
  const script = envExecBashEnvScript(process.platform === 'win32');

  if (await readFileSafe(envExecBashEnvPath()) !== script) await writeFileAtomic(envExecBashEnvPath(), script);

  return shellForm(envExecBashEnvPath());
}

/**
 * One line per project scope: `git|dir <TAB> key <TAB> env.sh <TAB> 0|1 (inherits the user scope) <TAB> partition`,
 * after one for the user scope, `user <TAB> - <TAB> env.sh <TAB> 0 <TAB> -`, when it is set up.
 * The env.sh field is `-` for a team that keeps its env out of shells. The
 * first line, `stamp <TAB> token`, changes with every change to the registry
 * or to an env.sh: a shell that inherited its env from one started in the
 * same directory loads again when the stamp it carries is not this one.
 */
function envScopesPath(): string {
  return path.join(getSoloaiHomeDir(), 'env-scopes');
}

/** Registry rows have five fields; project rows must name their partition, by an absolute path. */
function validScopeLine(line: string): boolean {
  const [kind, key, envSh, inherits, partition, ...extra] = line.split('\t');

  if (extra.length > 0 || !envSh || (envSh !== '-' && !path.isAbsolute(envSh))) return false;

  if (kind === 'user') return key === '-' && inherits === '0' && partition === '-';

  return (kind === 'git' || kind === 'dir') && Boolean(key) && (inherits === '0' || inherits === '1')
    && Boolean(partition) && path.isAbsolute(partition);
}

/** A path in the form the loader's `pwd` prints: forward slashes for a Windows path (Git Bash `pwd -W`). */
function shellForm(p: string): string {
  return isWindowsFormPath(p) ? p.replace(/\\/g, '/') : p;
}

/**
 * A directory the way the registry keys it and the loader's `__soloai_env_pwd`
 * prints it: a Windows path in its shell form, ASCII letters in lower case, as
 * Windows does not tell them apart and the loader's `tr A-Z a-z` folds them.
 */
function registryKey(p: string): string {
  return isWindowsFormPath(p) ? shellForm(p).replace(/[A-Z]/g, (letter) => letter.toLowerCase()) : p;
}

/**
 * The registry entry that routes `localConfig`'s directories to its env.sh, or
 * says whether the user scope's loads in shells. Null when its path cannot be
 * stored; `repository-unreadable` when git cannot read the project's
 * repository, so the key the loader looks it up by is unknown.
 */
async function scopeEntry(localConfig: LocalConfig, inShells = true): Promise<{ id: string; line: string } | 'repository-unreadable' | null> {
  let [kind, key] = ['user', '-'];

  if (localConfig.scope === 'project') {
    const { projectRoot } = localConfig;

    if (!projectRoot) return null;
    const common = await gitCommonDir(projectRoot);

    if (!common && await nearestGitEntry(projectRoot)) return 'repository-unreadable';
    [kind, key] = common
      ? ['git', common]
      : ['dir', await fs.promises.realpath(projectRoot).catch(() => projectRoot)];
  }

  const envSh = path.join(getDataHome(localConfig), 'env.sh');
  const partition = localConfig.scope === 'project' ? shellForm(getDataHome(localConfig)) : '-';
  const fields = [kind, registryKey(key), inShells ? shellForm(envSh) : '-', localConfig.inheritUserScope === true ? '1' : '0', partition];

  // A field holding a tab or a newline cannot be stored in the line format.
  if (localConfig.scope === 'project' && /[\t\n]/.test(localConfig.projectRoot ?? '')) {
    throw new Error('This project path contains a tab or newline and cannot be registered for team env routing. Rename the project directory, then run `soloai pull` again.');
  }

  if (fields.some((field) => /[\t\n]/.test(field))) return null;
  const id = `${kind}\t${fields[1]}\t`;

  return { id, line: fields.join('\t') };
}

/**
 * Record this scope in the registry, under its lock so two projects pulling
 * at once both land. A directory no project governs gets the user scope's
 * env.sh, and a project that inherits the user scope gets it too, unless the
 * user scope's team keeps its env out of shells (`injectShellProfile: false`):
 * its line, first so the loader reads it before any project's, says so. A
 * project team that does still governs its directories, so they load none of
 * its env and none of the user scope's. `envChanged` (its env.sh was just
 * rewritten) gives the registry a new stamp in the same change, so a shell that
 * inherited the old env.sh loads it again.
 */
export async function registerEnvScope(localConfig: LocalConfig, inShells: boolean, { envChanged = false }: { envChanged?: boolean } = {}): Promise<void> {
  let entry: Awaited<ReturnType<typeof scopeEntry>>;

  try {
    entry = await scopeEntry(localConfig, inShells);
  } catch (error) {
    const owner = localConfig.scope === 'project' ? localConfig.projectRoot : 'the user scope';
    const message = `Could not register team env for ${owner}: ${error instanceof Error ? error.message : String(error)}`;
    log.warn(message);
    throw new Error(message, { cause: error });
  }

  if (entry === 'repository-unreadable') {
    const message = `Could not register team env for ${localConfig.projectRoot}: git could not read the repository there, so its directories cannot be routed to this project's env. Run \`git status\` there to see why, then run \`soloai pull\` again.`;
    log.warn(message);
    throw new Error(message);
  }

  if (!entry) {
    const owner = localConfig.scope === 'project' ? localConfig.projectRoot : 'the user scope';
    const message = `Could not register team env for ${owner}: its path cannot be represented in the env routing registry.`;
    log.warn(message);
    throw new Error(message);
  }

  const update = await updateEnvScopes((lines) => {
    const others = lines.filter((line) => !line.startsWith(entry.id));

    return localConfig.scope === 'user' ? [entry.line, ...others] : [...others, entry.line];
  }, { changed: envChanged, fillUserLine: localConfig.scope !== 'user' });

  if (update.kind === 'unreadable') {
    const owner = localConfig.scope === 'project' ? localConfig.projectRoot : 'the user scope';
    log.warn(`Could not register team env for ${owner}: ${update.reason}`);
    throw new EnvScopesUnreadableError(update.reason);
  }

  if (update.kind === 'busy') {
    const owner = localConfig.scope === 'project' ? localConfig.projectRoot : 'the user scope';
    const message = `Could not register team env for ${owner}: the env routing registry lock stayed busy for five seconds. Run \`soloai pull\` again.`;
    log.warn(message);
    throw new Error(message);
  }

  if (localConfig.scope === 'project' && localConfig.projectRoot) await clearEnvScopePending(localConfig.projectRoot);
}

/**
 * The file in a checkout's git common directory that says a project whose
 * data lives in `~/.soloai/projects` governs it before a registry row does:
 * the loader then loads no user env there, as for a project set up in its
 * checkout. Outside git the data home is `<dir>/.soloai`, which says so already.
 */
const ENV_PENDING = 'soloai-env-pending';

/** Mark `projectRoot`'s checkout as a project's, until a registry row routes it (`registerEnvScope`). */
export async function markEnvScopePending(projectRoot: string): Promise<void> {
  const common = await gitCommonDir(projectRoot);

  if (!common) return;
  const registry = await readEnvScopes();

  if (registry.kind === 'read' && registry.lines.some((line) => validScopeLine(line) && line.startsWith(`git\t${registryKey(common)}\t`))) return;
  await fs.promises.writeFile(path.join(common, ENV_PENDING), '');
}

async function clearEnvScopePending(projectRoot: string): Promise<void> {
  const common = await gitCommonDir(projectRoot);

  if (common) await fs.promises.rm(path.join(common, ENV_PENDING), { force: true });
}

/** A pull's error for a registry it cannot read, and so must not rewrite: the pull fails. */
export class EnvScopesUnreadableError extends Error {
  constructor(reason: string) {
    super(`Could not read ${envScopesPath()} (${reason}), the registry that routes each directory to its scope's env. `
      + 'It was left as it is, so no project registered in it is lost, and shells load no team env while it cannot be read. '
      + 'Fix its permissions, then run `soloai pull` again.');
    this.name = 'EnvScopesUnreadableError';
  }
}

/**
 * The user scope's line for a registry that has none (an earlier version
 * pulled it), as its own pull would write it: from its config and its team's
 * `injectShellProfile`. Opted out when either cannot be read, so its env.sh
 * stays out of shells until it is pulled. Null when there is no user scope.
 */
async function userScopeLine(): Promise<string | null> {
  if (!await hasUserScopeInstall()) return null;
  const user = await loadLocalConfig({ dryRun: true, suppressMigrationNotice: true });
  const team = user ? await loadTeamConfig(user.repo.localPath, user) : null;

  if (!user || !team) {
    log.warn('Could not read the user scope\'s config or its team\'s soloai.yaml, so its env stays out of shells. Fix that config, then run `soloai pull` outside any project.');

    return `${USER_LINE}-\t0\t-`;
  }

  const entry = await scopeEntry(user, team.sharing.env.injectShellProfile ?? true);

  return entry === null || entry === 'repository-unreadable' ? null : entry.line;
}

/** Whether the registry lets the user scope's env.sh load in shells. */
export async function userEnvInShells(): Promise<boolean> {
  if (!await pathExists(envScopesPath())) return true;
  const registry = await readEnvScopes();

  if (registry.kind === 'unreadable') return false;

  return registry.lines.some((line) => validScopeLine(line)
    && line.startsWith(USER_LINE) && line.split('\t')[2] !== '-');
}

/** Take this scope out of the registry, so a project's directories get the user scope's env again. */
export async function unregisterEnvScope(localConfig: LocalConfig): Promise<void> {
  const entry = await scopeEntry(localConfig);

  // Its row cannot be found: it stays, and routes no shell while git cannot read the repository.
  if (!entry || entry === 'repository-unreadable') return;
  const update = await updateEnvScopes((lines) => lines.filter((line) => !line.startsWith(entry.id)), { fillUserLine: localConfig.scope !== 'user' });

  if (update.kind === 'unreadable') {
    log.warn(`Could not read ${envScopesPath()} (${update.reason}), so this scope's entry stays in it and the env loader stays installed. `
      + 'Fix its permissions, then run `soloai uninstall` again.');
  }

  if (localConfig.scope === 'project' && localConfig.projectRoot) await clearEnvScopePending(localConfig.projectRoot);
}

/**
 * Whether no remaining scope loads env through the loader. A registered scope
 * with `-` in its env path keeps its data but does not need the shell loader.
 */
export async function isLastEnvScope(localConfig: LocalConfig): Promise<boolean> {
  const found = await scopeEntry(localConfig);
  // A row that cannot be found counts as another scope's: the loader stays.
  const entry = found === 'repository-unreadable' ? null : found;
  const hasUserConfig = await hasUserScopeInstall();
  const registry = await readEnvScopes();

  // Which scopes it still routes is unknown, so the loader stays.
  if (registry.kind === 'unreadable') return false;

  const others = registry.lines
    .filter((line) => validScopeLine(line) && (entry === null || !line.startsWith(entry.id)));

  if (others.some((line) => (!line.startsWith(USER_LINE) || hasUserConfig)
    && Boolean(line.split('\t')[2]) && line.split('\t')[2] !== '-')) return false;

  // An older user install has no registry line, so the loader still uses its
  // fallback env.sh until a pull records the user's shell-loading preference.
  return localConfig.scope === 'user' || Boolean(others.some((line) => line.startsWith(USER_LINE))) || !hasUserConfig;
}

/** Whether any registered scope still asks shells to load an env file. */
export async function hasEnvLoadingScope(except?: LocalConfig): Promise<boolean> {
  const registry = await readEnvScopes();

  if (registry.kind === 'unreadable') return true;
  const found = except ? await scopeEntry(except) : null;
  const excluded = found === 'repository-unreadable' ? null : found;

  return registry.lines.some((line) => {
    if (!validScopeLine(line) || (excluded && line.startsWith(excluded.id))) return false;
    const envSh = line.split('\t')[2];

    return Boolean(envSh) && envSh !== '-';
  });
}

/** Remove the shell loader when no scope loads env; keep registry entries for opted-out scopes. */
export async function removeEnvLoader(): Promise<void> {
  // A registry that cannot be read keeps everything (`unregisterEnvScope` warned).
  if ((await readEnvScopes()).kind === 'unreadable') return;

  if (!await hasUserScopeInstall()) {
    await updateEnvScopes((lines) => lines.filter((line) => !line.startsWith(USER_LINE)));
  }

  await fs.promises.rm(envLoaderPath(), { force: true });
  await fs.promises.rm(envExecBashEnvPath(), { force: true });
  const registry = await readEnvScopes();

  if (registry.kind === 'unreadable') return;
  const scopes = registry.lines.filter((line) => line !== '' && !line.startsWith(STAMP));

  if (scopes.length === 0) await fs.promises.rm(envScopesPath(), { force: true });
}

/**
 * What a removal of `~/.soloai` keeps for registered projects: the loader
 * only when some project env loads and the registry (`files`), and each
 * project's data directory, which holds its env.sh (`partitions`). Empty when
 * none remain. A registry that cannot be read keeps the loader, itself and
 * every partition. Reads only: `forgetUserEnvScope` drops the user line.
 */
export async function envLoaderFilesForProjects(): Promise<{ files: string[]; partitions: string[] }> {
  const registry = await readEnvScopes();

  if (registry.kind === 'unreadable') {
    log.warn(`Could not read ${envScopesPath()} (${registry.reason}), so which projects still load their env through it is unknown: `
      + `kept it, ${envLoaderPath()} and every project's data in ${projectsRootDir()}. Fix its permissions, then run \`soloai uninstall\` again.`);

    return { files: [envLoaderPath(), envScopesPath(), projectsRootDir()], partitions: [] };
  }

  const projectEntries = registry.lines
    .filter((line) => validScopeLine(line) && !line.startsWith(USER_LINE));

  return {
    files: [
      ...projectEntries.some((line) => {
        const envSh = line.split('\t')[2];

        return Boolean(envSh) && envSh !== '-';
      }) ? [envLoaderPath()] : [],
      ...projectEntries.length > 0 ? [envScopesPath()] : [],
    ],
    partitions: [...new Set(await registeredProjectDataHomes(projectEntries))],
  };
}

/** Take the user scope's line out of a registry kept for projects, once the user scope is gone. */
export async function forgetUserEnvScope(): Promise<void> {
  await updateEnvScopes((lines) => lines.filter((line) => !line.startsWith(USER_LINE)));
}

/** Keep the partition recorded by each project registration, even without a live checkout. */
async function registeredProjectDataHomes(projectEntries: string[]): Promise<string[]> {
  return projectEntries.flatMap((line) => {
    const [kind, , , , partition] = line.split('\t');

    // Rows without an explicit partition are malformed. The shell loader also
    // skips them, so they cannot preserve an unrelated machine partition.
    if ((kind !== 'git' && kind !== 'dir') || !partition || partition === '-') return [];

    return [path.normalize(process.platform === 'win32' ? partition.replace(/[\\/]/g, path.sep) : partition)];
  });
}

const STAMP = 'stamp\t';
const USER_LINE = 'user\t-\t';

/**
 * The registry's lines, or why one that exists could not be read. Missing
 * reads as empty; unreadable never does: rewriting it, or concluding from it
 * that no project remains, would drop every project it routes.
 */
type EnvScopes =
  | { readonly kind: 'read'; readonly lines: readonly string[] }
  | { readonly kind: 'unreadable'; readonly reason: string };

async function readEnvScopes(): Promise<EnvScopes> {
  try {
    return { kind: 'read', lines: (await readFileIfExists(envScopesPath()) ?? '').split('\n') };
  } catch (error) {
    return { kind: 'unreadable', reason: error instanceof Error ? error.message : String(error) };
  }
}

/** What became of a registry change: `busy` when another command held its lock (already warned). */
type EnvScopesUpdate =
  | { readonly kind: 'applied' }
  | { readonly kind: 'busy' }
  | { readonly kind: 'unreadable'; readonly reason: string };

/**
 * Change the registry under its lock. A pull (`fillUserLine`) also writes the
 * user scope's line when it is missing, so no shell loads the user env.sh on
 * the fallback alone once any pull has run. A registry that cannot be read is
 * left as it is.
 */
async function updateEnvScopes(
  change: (lines: string[]) => string[],
  { changed = false, fillUserLine = false }: { changed?: boolean; fillUserLine?: boolean } = {},
): Promise<EnvScopesUpdate> {
  const file = envScopesPath();
  const lock = `${file}.lock`;
  let held = false;

  for (let attempt = 0; attempt < 100 && !held; attempt++) {
    held = await acquireLock(lock);

    if (!held) await new Promise((resolve) => setTimeout(resolve, 50));
  }

  if (!held) {
    log.warn(`Another soloai command is changing ${file}; this project's env reaches new shells after the next pull.`);

    return { kind: 'busy' };
  }

  try {
    const registry = await readEnvScopes();

    if (registry.kind === 'unreadable') return registry;
    const before = registry.lines.filter((line) => line !== '' && !line.startsWith(STAMP));
    const userLine = fillUserLine && !before.some((line) => line.startsWith(USER_LINE)) ? await userScopeLine() : null;
    const after = change(userLine ? [userLine, ...before] : before);

    if (changed || after.join('\n') !== before.join('\n')) {
      await writeFileAtomic(file, `${[`${STAMP}${crypto.randomUUID()}`, ...after].join('\n')}\n`);
    }

    return { kind: 'applied' };
  } finally {
    await releaseLock(lock);
  }
}

/** What a shell started in a directory loads, against what the scope governing it should. */
export type DirectoryEnv =
  | { readonly kind: 'loads-scope' }
  | { readonly kind: 'loads-other'; readonly loaded: readonly string[]; readonly expected: readonly string[] }
  | { readonly kind: 'shell-without-loader'; readonly shell: string }
  | { readonly kind: 'shell-failed'; readonly shell: string; readonly reason: string };

/** The name of `shell` when it runs the loader (zsh and bash do), else null. */
export function loaderShell(shell: string): 'zsh' | 'bash' | null {
  const name = path.basename(shell).replace(/\.exe$/i, '');

  return name === 'zsh' || name === 'bash' ? name : null;
}

/** The env files a loader shell in `localConfig`'s directories loads, in order, when they exist. */
export async function scopeEnvFiles(localConfig: LocalConfig): Promise<string[]> {
  const userEnvSh = path.join(getSoloaiHome('user'), 'env.sh');

  return localConfig.scope === 'project'
    ? [...(localConfig.inheritUserScope === true && await userEnvInShells() ? [userEnvSh] : []), path.join(getDataHome(localConfig), 'env.sh')]
    : [userEnvSh];
}

/**
 * Start the member's shell in `dir`, run the loader there, and compare the
 * env files it loaded with the ones `localConfig` (the scope governing `dir`)
 * should: the check runs the loader the way every shell does, so a broken
 * loader or a stale registry shows up here. Only zsh and bash run the loader.
 */
export async function directoryEnv(localConfig: LocalConfig, dir: string, shell = process.env.SHELL ?? ''): Promise<DirectoryEnv> {
  if (!loaderShell(shell)) return { kind: 'shell-without-loader', shell: path.basename(shell) || 'no SHELL' };
  const expected = (await scopeEnvFiles(localConfig)).map(shellForm);
  // A fresh resolution: none of what this process's shell already loaded. The
  // member's own value of each key it loaded comes back first, as
  // `__soloai_env_restore` puts it back, so a project's PATH cannot hide git.
  const env: NodeJS.ProcessEnv = { ...process.env };

  for (const key of (process.env.__SOLOAI_ENV_KEYS ?? '').split(' ').filter(Boolean)) {
    if (process.env[`__SOLOAI_ENV_SET_${key}`] === '2') env[key] = process.env[`__SOLOAI_ENV_PREV_${key}`];
    else delete env[key];
  }

  for (const key of Object.keys(env)) if (key.startsWith('__SOLOAI_ENV_') || key === 'BASH_ENV') delete env[key];
  let loaded: string[];

  try {
    const { stdout } = await promisify(execFile)(shell, [
      '-c', '. "$1" >/dev/null 2>&1; printf \'\\n%s%s\' "$2" "${__SOLOAI_ENV_FILES-}"', 'soloai', envLoaderPath(), LOADED_MARK,
    ], { cwd: dir, env, timeout: 10_000 });

    const at = stdout.lastIndexOf(LOADED_MARK);
    loaded = at === -1 ? [] : stdout.slice(at + LOADED_MARK.length).split('\n').filter(Boolean);
  } catch (error) {
    return { kind: 'shell-failed', shell, reason: error instanceof Error ? error.message : String(error) };
  }

  return loaded.join('\n') === expected.join('\n') ? { kind: 'loads-scope' } : { kind: 'loads-other', loaded, expected };
}

/** Where the loaded file list starts in the shell's output, after anything the member's own startup files print. */
const LOADED_MARK = '__SOLOAI_ENV_FILES__';

/**
 * The directory in the form the registry keys it (`registryKey`) on
 * Windows, whichever shell asks: Git Bash `pwd -W` prints the native form;
 * MSYS zsh and Cygwin print `/c/...`, `/cygdrive/c/...`, or a path under
 * their own root that only `cygpath -m` maps, which they ship. Then a
 * Windows path's ASCII letters in lower case, as `registryKey` folds them.
 */
const WINDOWS_PWD = `__soloai_env_pwd() {
  __soloai_cwd=$(builtin pwd -W 2>/dev/null) || __soloai_cwd=$(command cygpath -m "$(builtin pwd -P)" 2>/dev/null) || __soloai_cwd=$(builtin pwd -P) || return 1
  case $__soloai_cwd in /cygdrive/[A-Za-z] | /cygdrive/[A-Za-z]/*) __soloai_cwd=\${__soloai_cwd#/cygdrive} ;; esac
  case $__soloai_cwd in
    /[A-Za-z] | /[A-Za-z]/*)
      __soloai_rest=\${__soloai_cwd#/?}
      __soloai_cwd=\${__soloai_cwd#/}
      __soloai_cwd=\${__soloai_cwd%"$__soloai_rest"}:\${__soloai_rest:-/}
      ;;
  esac
  case $__soloai_cwd in [A-Za-z]:/* | //*) __soloai_cwd=$(printf '%s\\n' "$__soloai_cwd" | command tr A-Z a-z) || return 1 ;; esac
  printf '%s\\n' "$__soloai_cwd"
}`;

/**
 * Windows reads `token` and `TOKEN` as one variable, as resolution compares
 * them (env-key.ts), while the shell keeps both. One line per name to record
 * and per name to unset: `K <name>` for a variable the shell has in another
 * spelling of a key the files export, so leaving puts it back; `<n> <name>`
 * for every other spelling of a key file n exports, unset before it is
 * sourced, so the one spelling that remains holds the file's value.
 */
const WINDOWS_SPELLINGS = `__soloai_env_spellings() {
  {
    __soloai_i=0
    for __soloai_f in $__SOLOAI_ENV_FILES; do
      __soloai_i=$((__soloai_i + 1))
      [ -f "$__soloai_f" ] && __soloai_env_keys_of "$__soloai_f" "F $__soloai_i "
    done
    if [ -n "\${ZSH_VERSION-}" ]; then eval 'print -rl -- "\${(k)parameters[@]}"'; else compgen -v; fi
  } 2>/dev/null | command -p awk '
    NF == 3 && $1 == "F" { key[$2, ++count[$2]] = $3; if ($2 + 0 > files) files = $2 + 0; exported[$3] = 1; names[$3] = 1; next }
    NF == 1 && $1 ~ /^[A-Za-z_][A-Za-z0-9_]*$/ { names[$1] = 1 }
    END {
      for (i = 1; i <= files; i++) for (j = 1; j <= count[i]; j++) wanted[toupper(key[i, j])] = 1
      for (name in names) if (!(name in exported) && (toupper(name) in wanted)) print "K " name
      for (i = 1; i <= files; i++) for (j = 1; j <= count[i]; j++) for (name in names) {
        if (name != key[i, j] && toupper(name) == toupper(key[i, j])) print i " " name
      }
    }'
}`;

/** Write the loader script, unless it already says the same. */
export async function writeEnvLoader(): Promise<void> {
  const script = envLoaderScript({
    loaderFile: shellForm(envLoaderPath()),
    scopesFile: shellForm(envScopesPath()),
    userEnvSh: shellForm(path.join(getSoloaiHomeDir(), 'env.sh')),
    windows: process.platform === 'win32',
  });

  if (await readFileSafe(envLoaderPath()) === script) return;
  await writeFileAtomic(envLoaderPath(), script);
}

/**
 * The loader. POSIX sh that zsh (in sh emulation) and bash both run, sourced
 * by every shell the profile block reaches, so it prints nothing, fails
 * nothing, and outside git does no work when neither the directory nor the
 * registry's stamp has changed: the directory, the stamp and the files it
 * loaded are exported, so a child shell started in the same directory reuses
 * them. In a checkout it routes again, as a cd does.
 *
 * Every variable it sets for its own bookkeeping starts with `__soloai_` (the
 * shell's) or `__SOLOAI_ENV_` (exported, so a child shell started elsewhere
 * can put back what the member had before).
 */
function envLoaderScript({ loaderFile, scopesFile, userEnvSh, windows }: { loaderFile: string; scopesFile: string; userEnvSh: string; windows: boolean }): string {
  return `# DO NOT EDIT: written by soloai. Loads the team env of the scope that governs
# the shell's directory (#1018).
# Only bash and zsh run it. The block can sit in ~/.profile, which a POSIX sh
# login shell reads too: that shell returns here, before anything it cannot parse.
[ -n "\${BASH_VERSION-}\${ZSH_VERSION-}" ] || return 0
# A git that is a bash or zsh script starts a shell that reads this file
# again: one the loader's own git call started routes nothing, or it recurses.
[ -z "\${__SOLOAI_ENV_ROUTING-}" ] || return 0
__soloai_env_start() {
  # Keep ambient shell options out of loader assignments and pattern matching.
  # In bash the positional args remember allexport and nocasematch; zsh's
  # emulate -L sh scopes and restores its option set for this function.
  if [ -n "\${ZSH_VERSION-}" ]; then
    emulate -L sh
  else
    case $1 in *a*) set +a ;; esac
    [ "$2" = 1 ] && shopt -u nocasematch
  fi
__soloai_env_scopes=${shellQuoteValue(scopesFile)}
__soloai_env_user=${shellQuoteValue(userEnvSh)}
__soloai_env_loader=${shellQuoteValue(loaderFile)}

# A member's startup file may define a function by any command's name: the
# ones that decide the directory and its scope run as the shell or PATH has them.
${windows ? WINDOWS_PWD : '__soloai_env_pwd() { builtin pwd -W 2>/dev/null || builtin pwd -P; }'}
${windows ? `\n${WINDOWS_SPELLINGS}\n` : ''}
# The real path of directory $1. Never the member's cd: no CDPATH, no cd
# function, and in zsh no chpwd hooks (-q), any of which could print into it.
__soloai_env_realdir() {
  if [ -n "\${ZSH_VERSION-}" ]; then CDPATH= builtin cd -q -- "$1" 2>/dev/null; else CDPATH= builtin cd -- "$1" 2>/dev/null; fi \\
    && __soloai_env_pwd
}

# The env files the scope governing directory $1 loads, one per line. The
# user scope's line, before any project's, says whether its env.sh loads.
__soloai_env_files() {
  __soloai_kind=dir __soloai_key=$1 __soloai_found= __soloai_user=$__soloai_env_user
  # Registry rows cannot represent these paths. Return a no-op file so an
  # unregistered project never falls through to the user env.
  __soloai_env_bad_path "$1" && { printf '%s\\n' /dev/null; return 0; }
  # While a registry write is in flight, its current rows may not be complete.
  [ ! -e "$__soloai_env_scopes.lock" ] || return 0
  # Git names the repository, else the directory is in none: a .git entry in
  # it or above means git could not read one (not installed, failing, refused
  # or unreadable), so no scope is known and none loads.
  if __soloai_common=$(export __SOLOAI_ENV_ROUTING=1; command git -C "$1" rev-parse --git-common-dir 2>/dev/null); then
    case $__soloai_common in /* | ?:/*) ;; *) __soloai_common=$1/$__soloai_common ;; esac
    __soloai_key=$(__soloai_env_realdir "$__soloai_common") || return 0
    __soloai_kind=git
  elif __soloai_env_in_git "$1"; then
    return 0
  elif __soloai_env_project "$1"; then
    # Non-git registrations name the workspace, not the session's subdirectory.
    __soloai_key=$__soloai_dir
  fi
  if [ -e "$__soloai_env_scopes" ]; then
    # One that cannot be read may route this directory to any scope: load none.
    [ -f "$__soloai_env_scopes" ] && [ -r "$__soloai_env_scopes" ] || return 0
    # Once a registry exists, user env is opted in only by a valid user row.
    __soloai_user=
    while IFS= read -r __soloai_row; do
      __soloai_candidate_kind=\${__soloai_row%%'	'*}
      __soloai_candidate_rest=\${__soloai_row#*'	'}
      case $__soloai_candidate_rest in '	'*) __soloai_candidate_rest=\${__soloai_candidate_rest#*'	'} ;; esac
      __soloai_candidate_key=\${__soloai_candidate_rest%%'	'*}
      # As the CLI reads the registry: a row is exactly five non-empty fields.
      case $__soloai_row in
        '	'* | *'	' | *'		'* | *'	'*'	'*'	'*'	'*'	'*)
          if [ "$__soloai_candidate_kind" = "$__soloai_kind" ] && [ "$__soloai_candidate_key" = "$__soloai_key" ]; then __soloai_found=1; return 0; fi
          if [ "$__soloai_candidate_kind" = user ]; then __soloai_user=; fi
          continue
          ;;
        *'	'*'	'*'	'*'	'*) ;;
        *) continue ;;
      esac
      __soloai_k=\${__soloai_row%%'	'*} __soloai_row=\${__soloai_row#*'	'}
      __soloai_p=\${__soloai_row%%'	'*} __soloai_row=\${__soloai_row#*'	'}
      __soloai_f=\${__soloai_row%%'	'*} __soloai_row=\${__soloai_row#*'	'}
      __soloai_i=\${__soloai_row%%'	'*} __soloai_h=\${__soloai_row#*'	'}
      if [ "$__soloai_k" = user ]; then
        __soloai_user=
        if [ "$__soloai_p" = - ] && [ "$__soloai_i" = 0 ] && [ "$__soloai_h" = - ]; then
          case $__soloai_f in - | /* | ?:/*) [ "$__soloai_f" = - ] || __soloai_user=$__soloai_f ;; esac
        fi
      elif [ "$__soloai_k" = "$__soloai_kind" ] && [ "$__soloai_p" = "$__soloai_key" ]; then
        __soloai_found=1
        [ -n "$__soloai_h" ] && [ "$__soloai_h" != - ] || return 0
        case $__soloai_i in 0 | 1) ;; *) __soloai_found=1; return 0 ;; esac
        # As the CLI reads the registry: a relative path makes the row malformed.
        case $__soloai_f in - | /* | ?:/*) ;; *) __soloai_found=1; return 0 ;; esac
        case $__soloai_h in /* | ?:/*) ;; *) __soloai_found=1; return 0 ;; esac
        # An inherited user env is safe only while the project's own file can
        # be selected too. A missing or unreadable project file disables both.
        [ "$__soloai_f" = - ] || { [ -f "$__soloai_f" ] && [ -r "$__soloai_f" ]; } || return 0
        [ "$__soloai_f" != - ] && [ "$__soloai_i" = 1 ] && [ -n "$__soloai_user" ] && printf '%s\\n' "$__soloai_user"
        [ "$__soloai_f" = - ] || printf '%s\\n' "$__soloai_f"
        break
      fi
    done < "$__soloai_env_scopes"
  fi
  # A project set up in its checkout, or marked pending, loads no user env before it is registered.
  # The first line, \`?kind<TAB>key\`, tells the caller this user env came from
  # no registry row, so it checks the project markers again before reusing it.
  if [ -z "$__soloai_found" ] && [ -n "$__soloai_user" ] && ! __soloai_env_project "$1"; then printf '?%s\\t%s\\n%s\\n' "$__soloai_kind" "$__soloai_key" "$__soloai_user"; fi
}

# Whether directory $1 is in a project set up in its checkout, as
# \`detectProjectConfig\` reads one there: a \`.soloai/config.yaml\`, or a
# self-mode project's \`.soloai/soloai.yaml\`, at the top of its checkout
# (the nearest directory holding .git), or at the nearest parent outside git.
# The member's own ~/.soloai is the user scope's. A checkout whose project keeps
# its data in ~/.soloai/projects says so in its git common directory instead.
__soloai_env_project() {
  __soloai_dir=$1
  if [ "$__soloai_kind" = git ]; then
    [ -e "$__soloai_key/${ENV_PENDING}" ] && return 0
    until [ -e "$__soloai_dir/.git" ] || [ -L "$__soloai_dir/.git" ]; do
      __soloai_parent=\${__soloai_dir%/*}
      [ -n "$__soloai_parent" ] && [ "$__soloai_parent" != "$__soloai_dir" ] || return 1
      __soloai_dir=$__soloai_parent
    done
  else
    while :; do
      if { [ -e "$__soloai_dir/.soloai/config.yaml" ] || [ -e "$__soloai_dir/.soloai/soloai.yaml" ]; } &&
        [ "$(__soloai_env_realdir "$__soloai_dir/.soloai")" != "$(__soloai_env_realdir "\${__soloai_env_scopes%/*}")" ]; then return 0; fi
      __soloai_parent=\${__soloai_dir%/*}
      [ -n "$__soloai_parent" ] || __soloai_parent=/
      [ "$__soloai_parent" != "$__soloai_dir" ] || return 1
      __soloai_dir=$__soloai_parent
    done
  fi
  [ -e "$__soloai_dir/.soloai/config.yaml" ] || [ -e "$__soloai_dir/.soloai/soloai.yaml" ] || return 1
  [ "$(__soloai_env_realdir "$__soloai_dir/.soloai")" != "$(__soloai_env_realdir "\${__soloai_env_scopes%/*}")" ]
}

# Whether directory $1 or one above it holds a .git entry.
__soloai_env_in_git() {
  __soloai_dir=$1
  while :; do
    [ -e "$__soloai_dir/.git" ] || [ -L "$__soloai_dir/.git" ] && return 0
    __soloai_parent=\${__soloai_dir%/*}
    [ -n "$__soloai_parent" ] && [ "$__soloai_parent" != "$__soloai_dir" ] || break
    __soloai_dir=$__soloai_parent
  done
  [ -e /.git ] || [ -L /.git ]
}

__soloai_env_bad_path() {
  __soloai_env_bad_tab=$(printf '\\tX'); __soloai_env_bad_tab=\${__soloai_env_bad_tab%X}
  __soloai_env_bad_nl=$(printf 'X\\nY'); __soloai_env_bad_nl=\${__soloai_env_bad_nl#X}; __soloai_env_bad_nl=\${__soloai_env_bad_nl%Y}
  case $1 in *"$__soloai_env_bad_tab"* | *"$__soloai_env_bad_nl"*) return 0 ;; *) return 1 ;; esac
}

# Bash runs every PROMPT_COMMAND array entry from 5.1 on; older ones run only the first.
__soloai_env_prompt_array() {
  case $(declare -p PROMPT_COMMAND 2>/dev/null) in 'declare -a'*) ;; *) return 1 ;; esac
  [ "\${BASH_VERSINFO[0]}" -gt 5 ] || { [ "\${BASH_VERSINFO[0]}" -eq 5 ] && [ "\${BASH_VERSINFO[1]}" -ge 1 ]; }
}

# Drop the routing hook from one PROMPT_COMMAND string, wherever the member's
# later edits moved it. The prompt wrapper stands for the string it saved.
# Commands split on \`;\` and newlines, each kept with the separator it had.
__soloai_env_prompt_strip() {
  __soloai_prompt_rest=$1 __soloai_prompt_clean= __soloai_prompt_sep= __soloai_prompt_found=
  __soloai_prompt_seps=';
'
  while :; do
    __soloai_prompt=\${__soloai_prompt_rest%%[$__soloai_prompt_seps]*}
    __soloai_prompt_rest=\${__soloai_prompt_rest#"$__soloai_prompt"}
    __soloai_prompt_next=\${__soloai_prompt_rest%"\${__soloai_prompt_rest#?}"}
    __soloai_prompt_rest=\${__soloai_prompt_rest#?}
    __soloai_prompt_word=\${__soloai_prompt#"\${__soloai_prompt%%[![:space:]]*}"}
    __soloai_prompt_word=\${__soloai_prompt_word%"\${__soloai_prompt_word##*[![:space:]]}"}
    case $__soloai_prompt_word in
      __soloai_env_apply) __soloai_prompt_found=1 ;;
      '__soloai_env_prompt "$?" "\${PIPESTATUS[@]}"')
        __soloai_prompt_found=1
        if [ -n "\${__SOLOAI_ENV_PROMPT_COMMAND-}" ]; then
          __soloai_prompt_clean="$__soloai_prompt_clean$__soloai_prompt_sep$__SOLOAI_ENV_PROMPT_COMMAND"
        fi
        ;;
      *) __soloai_prompt_clean="$__soloai_prompt_clean$__soloai_prompt_sep$__soloai_prompt" ;;
    esac
    [ -n "$__soloai_prompt_clean" ] && __soloai_prompt_sep=$__soloai_prompt_next
    [ -n "$__soloai_prompt_rest" ] || break
  done
}

# Put back what the member had before the loaded files set it.
__soloai_env_unhook() {
  if [ -n "\${BASH_VERSION-}" ]; then
    if __soloai_env_prompt_array; then
      __soloai_prompts=()
      # Not __soloai_prompt: the strip overwrites that with each command it splits off.
      for __soloai_prompt_entry in "\${PROMPT_COMMAND[@]}"; do
        __soloai_env_prompt_strip "$__soloai_prompt_entry"
        if [ -z "$__soloai_prompt_found" ]; then __soloai_prompts+=("$__soloai_prompt_entry")
        elif [ -n "$__soloai_prompt_clean" ]; then __soloai_prompts+=("$__soloai_prompt_clean"); fi
      done
      PROMPT_COMMAND=("\${__soloai_prompts[@]}")
    else
      __soloai_env_prompt_strip "\${PROMPT_COMMAND-}"
      if [ -z "$__soloai_prompt_found" ]; then
        :
      elif [ -n "$__soloai_prompt_clean" ]; then
        PROMPT_COMMAND=$__soloai_prompt_clean
      elif [ "\${PROMPT_COMMAND-}" = '__soloai_env_prompt "$?" "\${PIPESTATUS[@]}"' ] && [ "\${__SOLOAI_ENV_PROMPT_COMMAND_SET-}" = 1 ]; then
        PROMPT_COMMAND=
      else
        unset PROMPT_COMMAND
      fi
    fi
    unset __SOLOAI_ENV_PROMPT_COMMAND __SOLOAI_ENV_PROMPT_COMMAND_SET
  elif [ -n "\${ZSH_VERSION-}" ]; then
    setopt localoptions no_ksh_arrays
    eval 'typeset -ga chpwd_functions; __soloai_prompts=(); for __soloai_prompt in "\${chpwd_functions[@]}"; do [[ "$__soloai_prompt" == __soloai_env_apply ]] || __soloai_prompts+=("$__soloai_prompt"); done; chpwd_functions=("\${__soloai_prompts[@]}")'
    eval 'typeset -ga precmd_functions; __soloai_prompts=(); for __soloai_prompt in "\${precmd_functions[@]}"; do [[ "$__soloai_prompt" == __soloai_env_precmd ]] || __soloai_prompts+=("$__soloai_prompt"); done; precmd_functions=("\${__soloai_prompts[@]}")'
  fi
}

# zsh runs chpwd only on a cd: each prompt takes BASH_ENV back, as bash's
# PROMPT_COMMAND does, from a startup file or command that set the member's own.
# A startup file after the block (.zshrc) may replace chpwd_functions: the
# prompt then routes a directory chpwd missed, and puts the cd hook back.
__soloai_env_precmd() {
  emulate -L sh
  if [ ! -f "$__soloai_env_loader" ] || [ "$PWD" != "\${__soloai_env_routed-}" ]; then __soloai_env_apply; return; fi
  __soloai_env_bash_env
  setopt localoptions no_ksh_arrays
  eval '(( \${chpwd_functions[(Ie)__soloai_env_apply]} )) || __soloai_env_hook'
}

# A scalar PROMPT_COMMAND keeps its form and export: the wrapper routes, recreates
# the preceding pipeline's $? and PIPESTATUS, then evaluates the member's string.
__soloai_env_prompt_status() { return "$1"; }
# A hook that saved this wrapper and became PROMPT_COMMAND after it, as VS Code's
# shell integration does, runs it again from inside the string it evaluates: that
# call has already routed, so it returns, and the hook goes on to its own work.
__soloai_env_prompt() {
  [ -z "\${__soloai_prompt_active-}" ] || return "$1"
  case $- in *a*) set +a; __soloai_prompt_allexport=1 ;; *) __soloai_prompt_allexport=0 ;; esac
  local __soloai_prompt_active=1
  local __soloai_prompt_saved_command=\${__SOLOAI_ENV_PROMPT_COMMAND-} __soloai_prompt_pipeline= __soloai_prompt_sep= __soloai_prompt_pipe
  local __soloai_prompt_status=$1 __soloai_prompt_natural=0
  shift
  for __soloai_prompt_pipe do
    __soloai_prompt_pipeline="$__soloai_prompt_pipeline$__soloai_prompt_sep __soloai_env_prompt_status $__soloai_prompt_pipe"
    __soloai_prompt_sep=' |'
    if [ "$__soloai_prompt_pipe" != 0 ] || ! shopt -qo pipefail; then __soloai_prompt_natural=$__soloai_prompt_pipe; fi
  done
  # A \`!\` pipeline leaves $? negated and PIPESTATUS as is: negate it again. A $?
  # PIPESTATUS cannot give is the command's own; it wins.
  if [ -n "$__soloai_prompt_pipeline" ] && [ "$__soloai_prompt_natural" != "$__soloai_prompt_status" ]; then
    if { [ "$__soloai_prompt_natural" = 0 ] && [ "$__soloai_prompt_status" = 1 ]; } || { [ "$__soloai_prompt_natural" != 0 ] && [ "$__soloai_prompt_status" = 0 ]; }; then
      __soloai_prompt_pipeline="!$__soloai_prompt_pipeline"
    else
      __soloai_prompt_pipeline=" __soloai_env_prompt_status $__soloai_prompt_status"
    fi
  elif [ -z "$__soloai_prompt_pipeline" ]; then
    __soloai_prompt_pipeline=" __soloai_env_prompt_status $__soloai_prompt_status"
  fi
  __soloai_env_apply
  [ "$__soloai_prompt_allexport" = 1 ] && set -a
  if [ -n "$__soloai_prompt_saved_command" ]; then
    eval "$__soloai_prompt_pipeline; $__soloai_prompt_saved_command"
  else
    eval "$__soloai_prompt_pipeline"
  fi
}

# \${array[*]} joins with IFS's first character: a space, whatever the member set.
__soloai_env_hook() {
  __soloai_hook_ifs_set=\${IFS+1} __soloai_hook_ifs=\${IFS-}
  IFS=' '
  case $- in *i*)
    if [ -n "\${ZSH_VERSION-}" ]; then
      setopt localoptions no_ksh_arrays
      __soloai_env_unhook
      eval 'typeset -ga chpwd_functions; __soloai_prompts=(__soloai_env_apply); for __soloai_prompt in "\${chpwd_functions[@]}"; do [[ "$__soloai_prompt" == __soloai_env_apply ]] || __soloai_prompts+=("$__soloai_prompt"); done; chpwd_functions=("\${__soloai_prompts[@]}")'
      eval 'typeset -ga precmd_functions; __soloai_prompts=(__soloai_env_precmd); for __soloai_prompt in "\${precmd_functions[@]}"; do [[ "$__soloai_prompt" == __soloai_env_precmd ]] || __soloai_prompts+=("$__soloai_prompt"); done; precmd_functions=("\${__soloai_prompts[@]}")'
    elif [ -n "\${BASH_VERSION-}" ]; then
      __soloai_env_unhook
      if __soloai_env_prompt_array; then
        PROMPT_COMMAND=(__soloai_env_apply "\${PROMPT_COMMAND[@]}")
      else
        __SOLOAI_ENV_PROMPT_COMMAND=\${PROMPT_COMMAND-}
        __SOLOAI_ENV_PROMPT_COMMAND_SET=\${PROMPT_COMMAND+1}
        # A child shell that inherits the wrapper restores the member's string from these.
        __soloai_prompt_decl=$(declare -p PROMPT_COMMAND 2>/dev/null) && __soloai_prompt_decl=\${__soloai_prompt_decl#declare -}
        case \${__soloai_prompt_decl%% *} in *x*) export __SOLOAI_ENV_PROMPT_COMMAND __SOLOAI_ENV_PROMPT_COMMAND_SET ;; esac
        PROMPT_COMMAND='__soloai_env_prompt "$?" "\${PIPESTATUS[@]}"'
      fi
    fi
  esac
  if [ -n "$__soloai_hook_ifs_set" ]; then IFS=$__soloai_hook_ifs; else unset IFS; fi
}

# Whether the shell exports $1, whatever other attributes it has: bash prints
# \`declare -ix\`, zsh \`export -i\`.
__soloai_env_exported() {
  if [ -n "\${ZSH_VERSION-}" ]; then
    __soloai_decl=$(typeset -p "$1" 2>/dev/null)
  else
    __soloai_decl=$(declare -p "$1" 2>/dev/null)
  fi
  case \${__soloai_decl%% "$1="*} in export | "export "* | *" -"*x*) return 0 ;; esac
  return 1
}

${ENV_PLAIN}

# Put back the member's own value of $1, which a loaded file set. A project's
# env.sh also calls it for a key it declares and the user scope's env.sh set.
# Assigned over, not unset, so its other attributes stay, and those
# \`__soloai_env_plain\` cleared come back after the value.
__soloai_env_restore() {
  eval "__soloai_set=\\\${__SOLOAI_ENV_SET_$1-}"
  if [ "$__soloai_set" = 1 ] || [ "$__soloai_set" = 2 ]; then
    eval "$1=\\\${__SOLOAI_ENV_PREV_$1}"
    if [ "$__soloai_set" = 2 ]; then export "$1"
    elif [ -n "\${ZSH_VERSION-}" ]; then typeset -g +x "$1"
    else export -n "$1"; fi
    eval "__soloai_attrs=\\\${__SOLOAI_ENV_ATTR_$1-}"
    if [ -z "$__soloai_attrs" ]; then :
    elif [ -n "\${ZSH_VERSION-}" ]; then typeset -g "-$__soloai_attrs" "$1"
    elif __soloai_env_global_attrs; then declare -g "-$__soloai_attrs" "$1"; fi
  else
    unset "$1"
  fi
}

# Put back every name the loaded files set that pattern $1 matches: a
# project's env.sh passes one per key it declares, every spelling of it on
# Windows. Its IFS is the loader's newline while it is sourced.
__soloai_env_keep() {
  __soloai_keep_ifs_set=\${IFS+1} __soloai_keep_ifs=\${IFS-}
  IFS=' '
  for __soloai_k in $__soloai_keys; do
    case $__soloai_k in $1) __soloai_env_restore "$__soloai_k" ;; esac
  done
  if [ -n "$__soloai_keep_ifs_set" ]; then IFS=$__soloai_keep_ifs; else unset IFS; fi
}

# The key list is space-separated, whatever IFS the member set.
__soloai_env_unapply() {
  __soloai_env_unhook
  __soloai_unapply_ifs_set=\${IFS+1} __soloai_unapply_ifs=\${IFS-}
  IFS=' '
  for __soloai_k in \${__SOLOAI_ENV_KEYS-}; do
    __soloai_env_restore "$__soloai_k"
    unset "__SOLOAI_ENV_SET_$__soloai_k" "__SOLOAI_ENV_PREV_$__soloai_k" "__SOLOAI_ENV_ATTR_$__soloai_k"
  done
  if [ -n "$__soloai_unapply_ifs_set" ]; then IFS=$__soloai_unapply_ifs; else unset IFS; fi
  unset __SOLOAI_ENV_KEYS
}

# The keys file $1 assigns, one per line after prefix $2: each line that starts
# \`export KEY=\` outside a quoted value. env.sh single-quotes every value and
# writes a quote inside one as '\\'', so no line of a multiline value counts.
# awk comes from the system's default path, whatever PATH the member set.
__soloai_env_keys_of() {
  command -p awk -v __soloai_prefix="\${2-}" 'BEGIN { q = sprintf("%c", 39); t = q "\\\\" q q }
    !open && /^export [A-Za-z_][A-Za-z0-9_]*=/ { k = substr($0, 8); sub(/=.*/, "", k); print __soloai_prefix k }
    { s = $0; while ((i = index(s, t)) > 0) s = substr(s, 1, i - 1) substr(s, i + 4); open = (open + gsub(q, "", s)) % 2 }' "$1"
}

# One file per line. No here-document: a sandboxed tool may not let the shell
# create the temp file one needs. Read every file's keys before sourcing any;
# env files can change PATH, and the loader runs no external command afterwards.
# A file whose keys cannot be read is not sourced: nothing could unapply it.
__soloai_env_load() {
  __soloai_keys=
  __soloai_unscanned=
  __soloai_ifs_set=\${IFS+1} __soloai_ifs=\${IFS-}
  IFS='
'
  for __soloai_f in $__SOLOAI_ENV_FILES; do
    [ -f "$__soloai_f" ] || continue
    [ -r "$__soloai_f" ] || { __soloai_unscanned="$__soloai_unscanned
$__soloai_f"; continue; }
    if ! __soloai_file_keys=$(__soloai_env_keys_of "$__soloai_f"); then
      __soloai_unscanned="$__soloai_unscanned
$__soloai_f"
      continue
    fi
    for __soloai_k in $__soloai_file_keys; do
      case " $__soloai_keys " in *" $__soloai_k "*) continue ;; esac
      __soloai_keys="$__soloai_keys $__soloai_k"
    done
  done
  # The selected files form one routing decision. If a file could not be
  # scanned, source none of them so an inherited user file cannot leak alone.
  if [ -n "$__soloai_unscanned" ]; then __soloai_keys=; fi
  __soloai_plan=${windows ? '$(__soloai_env_spellings) || __soloai_unscanned=$__SOLOAI_ENV_FILES' : ''}
  for __soloai_k in $__soloai_plan; do
    case $__soloai_k in
      'K '*)
        __soloai_k=\${__soloai_k#K }
        case " $__soloai_keys " in *" $__soloai_k "*) ;; *) __soloai_keys="$__soloai_keys $__soloai_k" ;; esac
        ;;
    esac
  done
  __soloai_key_ifs=$IFS
  IFS=' \n'
  for __soloai_k in $__soloai_keys; do
    eval "__soloai_set=\\\${$__soloai_k+1}"
    if [ "$__soloai_set" = 1 ]; then
      # Remove inherited export attributes from bookkeeping before writing it.
      unset "__SOLOAI_ENV_SET_$__soloai_k" "__SOLOAI_ENV_PREV_$__soloai_k" "__SOLOAI_ENV_ATTR_$__soloai_k"
      if __soloai_env_exported "$__soloai_k"; then
        eval "export __SOLOAI_ENV_SET_$__soloai_k=2 __SOLOAI_ENV_PREV_$__soloai_k=\\"\\$$__soloai_k\\""
      else
        eval "__SOLOAI_ENV_SET_$__soloai_k=1 __SOLOAI_ENV_PREV_$__soloai_k=\\"\\$$__soloai_k\\""
      fi
      __soloai_env_plain "$__soloai_k"
    fi
  done
  IFS=$__soloai_key_ifs
  if [ -z "$__soloai_unscanned" ]; then
    __soloai_i=0
    for __soloai_f in $__SOLOAI_ENV_FILES; do
      __soloai_i=$((__soloai_i + 1))
      [ -f "$__soloai_f" ] && [ -r "$__soloai_f" ] || { __soloai_unscanned=1; break; }
    done
  fi
  if [ -z "$__soloai_unscanned" ]; then
    __soloai_i=0
    for __soloai_f in $__SOLOAI_ENV_FILES; do
      __soloai_i=$((__soloai_i + 1))
      [ -f "$__soloai_f" ] || continue
      case "
$__soloai_unscanned
" in *"
$__soloai_f
"*) continue ;; esac
      for __soloai_k in $__soloai_plan; do
        case $__soloai_k in "$__soloai_i "*) unset "\${__soloai_k#* }" ;; esac
      done
      . "$__soloai_f"
    done
  fi
  if [ -n "$__soloai_ifs_set" ]; then IFS=$__soloai_ifs; else unset IFS; fi
  export __SOLOAI_ENV_KEYS="$__soloai_keys"
}

# bash reads no startup file for \`bash -c\`, except the one BASH_ENV names:
# point it here, so a bash this shell starts, a zsh's too, gets the env of its
# own directory. The member's own BASH_ENV is kept, to source after.
__soloai_env_bash_env() {
  [ "\${BASH_ENV-}" = "$__soloai_env_loader" ] && return 0
  if [ "\${BASH_ENV+x}" = x ]; then
    unset __SOLOAI_ENV_BASH_ENV __SOLOAI_ENV_BASH_ENV_SET
    if __soloai_env_exported BASH_ENV; then
      export __SOLOAI_ENV_BASH_ENV="$BASH_ENV" __SOLOAI_ENV_BASH_ENV_SET=2
    else
      __SOLOAI_ENV_BASH_ENV="$BASH_ENV" __SOLOAI_ENV_BASH_ENV_SET=1
    fi
  else
    unset __SOLOAI_ENV_BASH_ENV __SOLOAI_ENV_BASH_ENV_SET
  fi
  export BASH_ENV="$__soloai_env_loader"
}

__soloai_env_apply() {
  __soloai_env_routed=$PWD
  if [ -n "\${ZSH_VERSION-}" ]; then
    emulate -L sh
  else
    case $- in *a*) set +a; __soloai_env_apply_allexport=1 ;; *) __soloai_env_apply_allexport=0 ;; esac
    if shopt -q nocasematch; then __soloai_env_apply_nocasematch=1; shopt -u nocasematch; else __soloai_env_apply_nocasematch=0; fi
  fi
  __soloai_env_apply_body
  __soloai_env_apply_status=$?
  if [ -n "\${BASH_VERSION-}" ]; then
    [ "$__soloai_env_apply_nocasematch" = 1 ] && shopt -s nocasematch
    [ "$__soloai_env_apply_allexport" = 1 ] && set -a
    unset __soloai_env_apply_nocasematch __soloai_env_apply_allexport
  fi
  return "$__soloai_env_apply_status"
}

__soloai_env_apply_body() {
  [ -n "\${ZSH_VERSION-}" ] && emulate -L sh
  # Resolution runs in the member's environment so PATH and GIT_* from the
  # previous directory cannot redirect git or prevent it from being found.
  __soloai_env_unapply
  # An already-open shell may still hold this function after uninstall removes
  # the loader file. Unapply its values and hook, then leave it clean.
  if [ ! -f "$__soloai_env_loader" ]; then
    case \${__SOLOAI_ENV_BASH_ENV_SET-} in
      1 | 2)
        unset BASH_ENV
        BASH_ENV=$__SOLOAI_ENV_BASH_ENV
        [ "$__SOLOAI_ENV_BASH_ENV_SET" = 2 ] && export BASH_ENV
        ;;
      *) unset BASH_ENV ;;
    esac
    unset __SOLOAI_ENV_BASH_ENV __SOLOAI_ENV_BASH_ENV_SET __SOLOAI_ENV_DIR __SOLOAI_ENV_STAMP __SOLOAI_ENV_FILES __SOLOAI_ENV_ROUTE
    return 0
  fi
  # Again on each cd: a startup file the member's runs after this one may set its own.
  __soloai_env_bash_env
  __soloai_d=$(__soloai_env_pwd) || { unset __SOLOAI_ENV_DIR __SOLOAI_ENV_FILES __SOLOAI_ENV_ROUTE; return 0; }
  # Changes with the registry and with every env.sh a pull rewrites.
  __soloai_stamp=
  if [ -e "$__soloai_env_scopes.lock" ]; then
    __soloai_stamp=registry-locked
  elif [ -f "$__soloai_env_scopes" ] && [ -r "$__soloai_env_scopes" ]; then
    { IFS= read -r __soloai_stamp < "$__soloai_env_scopes"; } 2>/dev/null || :
  elif [ -e "$__soloai_env_scopes" ]; then
    __soloai_stamp=registry-unreadable
  fi
  # A child in the same directory reuses its parent's files only where the
  # whole decision can be checked again without git: outside a checkout, with
  # the same stamp, and under no project marker, which a nearer workspace may
  # have added since. In a checkout only git can tell, so it routes again, as a cd does.
  __soloai_cached= __soloai_kind=dir
  if [ "$__soloai_stamp" = "\${__SOLOAI_ENV_STAMP-}" ] && [ "$__soloai_d" = "\${__SOLOAI_ENV_DIR-}" ] && ! __soloai_env_in_git "$__soloai_d" && ! __soloai_env_project "$__soloai_d"; then
    __soloai_cached=1 __soloai_files=\${__SOLOAI_ENV_FILES-} __soloai_route=\${__SOLOAI_ENV_ROUTE-}
    case $__soloai_route in '' | dir'	'*) ;; *) __soloai_cached= ;; esac
  fi
  # A non-interactive bash started with the profile block runs this twice in
  # one process: from the block, then as the BASH_ENV that pass exported. The
  # second pass takes the route the first asked git for, once, while the
  # directory, the stamp, PATH and every GIT_* variable are as they were, and
  # outside a checkout no project marker may have appeared in between. It
  # still loads the files, so a team value wins over a later profile line.
  __soloai_fp=
  if [ -n "\${BASH_VERSION-}" ]; then
    case $- in
      *i*) ;;
      *)
        eval 'for __soloai_n in PATH \${!GIT_*}; do __soloai_fp="$__soloai_fp$__soloai_n=\${!__soloai_n}
"; done'
        if [ -z "$__soloai_cached" ] && [ "$__soloai_fp" = "\${__soloai_once_fp-}" ] && [ "$__soloai_d" = "\${__soloai_once_dir-}" ] && [ "$__soloai_stamp" = "\${__soloai_once_stamp-}" ] &&
          { __soloai_env_in_git "$__soloai_d" || ! __soloai_env_project "$__soloai_d"; }; then
          __soloai_cached=1 __soloai_files=$__soloai_once_files __soloai_route=$__soloai_once_route
        fi
        ;;
    esac
  fi
  unset __soloai_once_fp __soloai_once_dir __soloai_once_stamp __soloai_once_files __soloai_once_route
  if [ -z "$__soloai_cached" ]; then
    __soloai_files=$(__soloai_env_files "$__soloai_d") __soloai_route=
    case $__soloai_files in
      '?'*)
        __soloai_route=\${__soloai_files%%'
'*}
        __soloai_route=\${__soloai_route#?} __soloai_files=\${__soloai_files#*'
'}
        ;;
    esac
    # Never exported: a child shell is another process, and asks git itself.
    if [ -n "$__soloai_fp" ]; then
      __soloai_once_fp=$__soloai_fp __soloai_once_dir=$__soloai_d __soloai_once_stamp=$__soloai_stamp
      __soloai_once_files=$__soloai_files __soloai_once_route=$__soloai_route
    fi
  fi
  export __SOLOAI_ENV_DIR="$__soloai_d" __SOLOAI_ENV_STAMP="$__soloai_stamp"
  export __SOLOAI_ENV_FILES="$__soloai_files" __SOLOAI_ENV_ROUTE="$__soloai_route"
  __soloai_env_load
  # Team files may set names that control loader routing. Keep the original
  # member BASH_ENV for chaining, and reassert the loader's exported state.
  export BASH_ENV="$__soloai_env_loader" __SOLOAI_ENV_DIR="$__soloai_d" __SOLOAI_ENV_STAMP="$__soloai_stamp" __SOLOAI_ENV_FILES="$__soloai_files" __SOLOAI_ENV_ROUTE="$__soloai_route"
  __soloai_env_hook
  return 0
}

# A bash that runs this as its BASH_ENV sources the member's own, once, before
# the team env: with the previous directory's env unapplied first, so the
# member's file sees their own environment, and the team env wins a key both set.
if [ -n "\${BASH_VERSION-}" ] && [ "\${BASH_ENV-}" = "$__soloai_env_loader" ] && [ -z "\${__soloai_env_chained-}" ]; then
  case $- in
    *i*) ;;
    *)
      __soloai_env_chained=1
      __soloai_env_unapply
      # The member's file runs with BASH_ENV naming it, as bash would run it. If
      # it sets another, \`__soloai_env_bash_env\` keeps that one for chaining.
      if [ -n "\${__SOLOAI_ENV_BASH_ENV-}" ] && [ -f "$__SOLOAI_ENV_BASH_ENV" ]; then
        __soloai_env_member_bash_env=$__SOLOAI_ENV_BASH_ENV
        BASH_ENV=$__soloai_env_member_bash_env
        . "$__soloai_env_member_bash_env"
        [ "\${BASH_ENV-}" = "$__soloai_env_member_bash_env" ] && BASH_ENV=$__soloai_env_loader
        unset __soloai_env_member_bash_env
      fi
      ;;
  esac
fi
__soloai_env_apply
:
  if [ -n "\${BASH_VERSION-}" ]; then
    [ "$2" = 1 ] && shopt -s nocasematch
    case $1 in *a*) set -a ;; esac
  fi
}
if [ -n "\${BASH_VERSION-}" ] && shopt -q nocasematch; then
  __soloai_env_start "$-" 1
else
  __soloai_env_start "$-" 0
fi
`;
}
