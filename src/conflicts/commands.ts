import { autoDetectInit, saveLocalConfigForScope } from '../config.js';
import {
  ConflictPolicySchema,
  getDataHome,
  getSoloaiHomeDir,
  type ConflictPolicy,
  type GlobalOptions,
} from '../types.js';
import { log } from '@soloai/shared/log';
import {
  loadConflictsFile,
  loadPendingConflicts,
  recordConflictResolution,
  resetConflictResolutions,
  setConflictPolicy,
} from './store.js';
import {
  ConflictChoiceSchema,
  supportsBothChoice,
  type ConflictChoice,
} from './types.js';
import { interactivePromptConflictChoice } from './resolver.js';

async function resolveDataHome(): Promise<{ dataHome: string; localConfig?: Awaited<ReturnType<typeof autoDetectInit>>['localConfig'] }> {
  try {
    const { localConfig } = await autoDetectInit();
    return { dataHome: getDataHome(localConfig), localConfig };
  } catch {
    return { dataHome: getSoloaiHomeDir() };
  }
}

export async function conflictsList(options: GlobalOptions & { json?: boolean } = {}): Promise<void> {
  const { dataHome, localConfig } = await resolveDataHome();
  const store = await loadConflictsFile(dataHome);
  const pending = await loadPendingConflicts(dataHome);
  const effectivePolicy = localConfig?.conflictPolicy ?? store.policy ?? 'ask';

  if (options.json) {
    console.log(JSON.stringify({
      policy: effectivePolicy,
      pending: pending.items,
      resolutions: store.resolutions,
    }, null, 2));
    return;
  }

  console.log(`Conflict policy: ${effectivePolicy}`);
  console.log('');

  if (pending.items.length > 0) {
    console.log(`Pending conflicts (${pending.items.length}):`);
    for (const item of pending.items) {
      const bothHint = item.supportsBoth ? ' | both' : '';
      console.log(`  - ${item.key} [source: ${item.teamSource}, reason: ${item.reason}, active: ${item.activeChoice}]`);
      console.log(`    Resolve: soloai conflicts resolve ${item.key} --use <personal|team${bothHint}>`);
    }
    console.log('');
  } else {
    console.log('Pending conflicts: none');
    console.log('');
  }

  const resolvedKeys = Object.keys(store.resolutions).sort();
  if (resolvedKeys.length > 0) {
    console.log(`Saved resolutions (${resolvedKeys.length}):`);
    for (const key of resolvedKeys) {
      const entry = store.resolutions[key]!;
      console.log(`  - ${key} -> ${entry.choice} (team: ${entry.teamSource}, decided: ${entry.decidedAt.slice(0, 10)})`);
    }
  } else {
    console.log('Saved resolutions: none');
  }
}

export async function conflictsPolicyCommand(
  policyArg?: string,
  options: GlobalOptions = {},
): Promise<void> {
  const { dataHome, localConfig } = await resolveDataHome();
  if (!policyArg) {
    const store = await loadConflictsFile(dataHome);
    const effectivePolicy = localConfig?.conflictPolicy ?? store.policy ?? 'ask';
    console.log(`Current conflict policy: ${effectivePolicy}`);
    console.log('Available policies: ask (default), personal, team');
    return;
  }

  const parsed = ConflictPolicySchema.safeParse(policyArg);
  if (!parsed.success) {
    log.error(`Invalid conflict policy "${policyArg}". Expected one of: ask, personal, team.`);
    process.exitCode = 2;
    return;
  }

  const policy: ConflictPolicy = parsed.data;
  if (options.dryRun) {
    log.info(`[dry-run] Would set conflict policy to "${policy}"`);
    return;
  }

  await setConflictPolicy(policy, dataHome);
  if (localConfig) {
    localConfig.conflictPolicy = policy;
    await saveLocalConfigForScope(localConfig);
  }
  log.success(`Conflict policy set to "${policy}"`);
}

export async function conflictsResolveCommand(
  key?: string,
  options: GlobalOptions & { use?: string; sync?: boolean } = {},
): Promise<void> {
  const { dataHome } = await resolveDataHome();
  const pending = await loadPendingConflicts(dataHome);
  const store = await loadConflictsFile(dataHome);

  let explicitChoice: ConflictChoice | undefined;
  if (options.use !== undefined) {
    const parsed = ConflictChoiceSchema.safeParse(options.use);
    if (!parsed.success) {
      log.error(`Invalid choice "${options.use}". Expected: personal, team, or both.`);
      process.exitCode = 2;
      return;
    }
    explicitChoice = parsed.data;
  }

  if (key) {
    const pendingItem = pending.items.find((item) => item.key === key);
    const existing = store.resolutions[key];
    if (!pendingItem && !existing) {
      log.error(`Conflict "${key}" not found in pending or saved resolutions. Run \`soloai conflicts list\`.`);
      process.exitCode = 1;
      return;
    }

    const type = pendingItem?.type ?? (key.split(':')[0] as NonNullable<typeof pendingItem>['type']);
    const allowBoth = supportsBothChoice(type);

    let choice: ConflictChoice;
    if (explicitChoice) {
      if (explicitChoice === 'both' && !allowBoth) {
        log.error(`Resource type "${type}" does not support "both". Choose "personal" or "team".`);
        process.exitCode = 2;
        return;
      }
      choice = explicitChoice;
    } else if (pendingItem) {
      const answer = await interactivePromptConflictChoice(
        {
          type: pendingItem.type,
          name: pendingItem.name,
          teamSource: pendingItem.teamSource,
          personalHash: pendingItem.personalHash,
          teamHash: pendingItem.teamHash,
          personalPath: pendingItem.personalPath,
          teamPath: pendingItem.teamPath,
          personalPreview: pendingItem.personalPreview,
          teamPreview: pendingItem.teamPreview,
        },
        pendingItem.reason,
        allowBoth,
      );
      if (answer === 'skip') {
        log.info(`Skipped ${key}`);
        return;
      }
      choice = answer;
    } else {
      log.error(`Specify --use <personal|team${allowBoth ? '|both' : ''}> to change a saved resolution.`);
      process.exitCode = 2;
      return;
    }

    if (options.dryRun) {
      log.info(`[dry-run] Would resolve ${key} -> ${choice}`);
      return;
    }

    await recordConflictResolution(
      key,
      {
        choice,
        teamSource: pendingItem?.teamSource ?? existing!.teamSource,
        personalHash: pendingItem?.personalHash ?? existing!.personalHash,
        teamHash: pendingItem?.teamHash ?? existing!.teamHash,
      },
      dataHome,
    );
    log.success(`Resolved ${key} -> ${choice}`);

    if (options.sync !== false) {
      const { pull } = await import('../pull.js');
      await pull({ ...options, force: true, interactive: false });
    }
    return;
  }

  // Resolve all pending conflicts interactively (or with --use)
  if (pending.items.length === 0) {
    log.info('No pending conflicts to resolve.');
    return;
  }

  let resolvedCount = 0;
  for (const item of pending.items) {
    let choice: ConflictChoice | 'skip';
    if (explicitChoice) {
      choice = explicitChoice === 'both' && !item.supportsBoth ? 'personal' : explicitChoice;
    } else {
      choice = await interactivePromptConflictChoice(
        {
          type: item.type,
          name: item.name,
          teamSource: item.teamSource,
          personalHash: item.personalHash,
          teamHash: item.teamHash,
          personalPath: item.personalPath,
          teamPath: item.teamPath,
          personalPreview: item.personalPreview,
          teamPreview: item.teamPreview,
        },
        item.reason,
        item.supportsBoth,
      );
    }

    if (choice === 'skip') continue;
    if (!options.dryRun) {
      await recordConflictResolution(
        item.key,
        {
          choice,
          teamSource: item.teamSource,
          personalHash: item.personalHash,
          teamHash: item.teamHash,
        },
        dataHome,
      );
    }
    resolvedCount += 1;
    log.success(`Resolved ${item.key} -> ${choice}`);
  }

  if (resolvedCount > 0 && !options.dryRun && options.sync !== false) {
    const { pull } = await import('../pull.js');
    await pull({ ...options, force: true, interactive: false });
  }
}

export async function conflictsResetCommand(
  key?: string,
  options: GlobalOptions & { all?: boolean } = {},
): Promise<void> {
  if (!key && !options.all) {
    log.error('Provide a conflict key (e.g. skill:code-review) or pass --all to reset all saved resolutions.');
    process.exitCode = 2;
    return;
  }
  const { dataHome } = await resolveDataHome();
  if (options.dryRun) {
    log.info(`[dry-run] Would reset ${key ?? 'all saved conflict resolutions'}`);
    return;
  }
  const count = await resetConflictResolutions(options.all ? undefined : key, dataHome);
  if (count === 0) {
    log.info(key ? `No saved resolution found for "${key}".` : 'No saved resolutions to reset.');
  } else {
    log.success(`Reset ${count} conflict resolution(s). Next \`soloai pull\` will re-evaluate them.`);
  }
}
