import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import type { ConflictPolicy } from '../types.js';
import {
  classifyConflictStaleness,
  loadConflictsFile,
  saveConflictsFile,
  savePendingConflicts,
} from './store.js';
import {
  conflictKey,
  supportsBothChoice,
  type ConflictCandidate,
  type ConflictChoice,
  type ConflictDecision,
  type ConflictReason,
  type PendingConflictItem,
} from './types.js';

export type PromptChoiceFn = (
  candidate: ConflictCandidate,
  reason: ConflictReason,
  allowBoth: boolean,
) => Promise<ConflictChoice | 'skip'>;

export interface ResolveConflictsOptions {
  dataHome?: string;
  policyOverride?: ConflictPolicy;
  interactive?: boolean;
  dryRun?: boolean;
  promptChoice?: PromptChoiceFn;
}

export interface ResolveConflictsResult {
  policy: ConflictPolicy;
  decisions: Map<string, ConflictDecision>;
  pending: PendingConflictItem[];
  promptedCount: number;
}

function describeReason(reason: ConflictReason): string {
  switch (reason) {
    case 'new': return 'new conflict between personal and team resource';
    case 'personal-changed': return 'your personal version changed since last decision';
    case 'team-changed': return 'the team version changed since last decision';
    case 'both-changed': return 'both personal and team versions changed since last decision';
  }
}

export async function interactivePromptConflictChoice(
  candidate: ConflictCandidate,
  reason: ConflictReason,
  allowBoth: boolean,
): Promise<ConflictChoice | 'skip'> {
  const key = conflictKey(candidate.type, candidate.name);
  console.log('');
  console.log(`Conflict detected: ${key} (${describeReason(reason)})`);
  console.log(`  [p] Personal (${candidate.personalPath || 'personal store'}) [hash: ${candidate.personalHash}]`);
  if (candidate.personalPreview) {
    const firstLine = candidate.personalPreview.split('\n')[0] ?? '';
    console.log(`      ${firstLine.slice(0, 100)}`);
  }
  console.log(`  [t] Team:${candidate.teamSource} (${candidate.teamPath || candidate.teamSource}) [hash: ${candidate.teamHash}]`);
  if (candidate.teamPreview) {
    const firstLine = candidate.teamPreview.split('\n')[0] ?? '';
    console.log(`      ${firstLine.slice(0, 100)}`);
  }
  if (allowBoth) {
    console.log(`  [b] Both (personal as "${candidate.name}", team as "${candidate.teamSource}-${candidate.name}")`);
  }
  console.log('  [s] Skip for now (keep current copy and mark pending)');

  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const choicesHint = allowBoth ? '[p/t/b/s]' : '[p/t/s]';
    const raw = (await rl.question(`Choose version for ${key} ${choicesHint} (default: p): `)).trim().toLowerCase();
    if (raw === '' || raw === 'p' || raw === 'personal') return 'personal';
    if (raw === 't' || raw === 'team') return 'team';
    if (allowBoth && (raw === 'b' || raw === 'both')) return 'both';
    return 'skip';
  } finally {
    rl.close();
  }
}

/**
 * Resolve every detected conflict between personal resources and attached SoloAI
 * sources according to policy (`ask` | `personal` | `team`) and persisted
 * content-hash fingerprints in `conflicts.yaml`.
 */
export async function resolveConflicts(
  candidates: ConflictCandidate[],
  options: ResolveConflictsOptions = {},
): Promise<ResolveConflictsResult> {
  const store = await loadConflictsFile(options.dataHome);
  const policy: ConflictPolicy = options.policyOverride ?? store.policy ?? 'ask';
  const canPrompt = Boolean(options.interactive && (options.promptChoice || (stdin.isTTY && stdout.isTTY)));
  const promptFn = options.promptChoice ?? interactivePromptConflictChoice;

  const decisions = new Map<string, ConflictDecision>();
  const pending: PendingConflictItem[] = [];
  let storeDirty = false;
  let promptedCount = 0;

  for (const candidate of candidates) {
    const key = conflictKey(candidate.type, candidate.name);
    const allowBoth = supportsBothChoice(candidate.type);
    const existing = store.resolutions[key];

    // Identical content hashes are not conflicts — personal version already matches team.
    if (candidate.personalHash === candidate.teamHash) {
      decisions.set(key, {
        key,
        candidate,
        choice: 'personal',
        source: 'cached',
      });
      continue;
    }

    const staleness = classifyConflictStaleness(existing, candidate.personalHash, candidate.teamHash);
    if (staleness.matched && existing) {
      const effectiveChoice: ConflictChoice =
        existing.choice === 'both' && !allowBoth ? 'personal' : existing.choice;
      decisions.set(key, {
        key,
        candidate,
        choice: effectiveChoice,
        source: 'cached',
      });
      continue;
    }
    const reason: ConflictReason = staleness.matched ? 'new' : staleness.reason;

    if (policy === 'personal' || policy === 'team') {
      const choice: ConflictChoice = policy;
      store.resolutions[key] = {
        choice,
        teamSource: candidate.teamSource,
        personalHash: candidate.personalHash,
        teamHash: candidate.teamHash,
        decidedAt: new Date().toISOString(),
      };
      storeDirty = true;
      decisions.set(key, {
        key,
        candidate,
        choice,
        source: 'policy',
      });
      continue;
    }

    // Policy is 'ask'
    const fallbackChoice: ConflictChoice = existing
      ? (existing.choice === 'both' && !allowBoth ? 'personal' : existing.choice)
      : 'personal';

    if (canPrompt && !options.dryRun) {
      promptedCount += 1;
      const answer = await promptFn(candidate, reason, allowBoth);
      if (answer !== 'skip') {
        const finalChoice: ConflictChoice = answer === 'both' && !allowBoth ? 'personal' : answer;
        store.resolutions[key] = {
          choice: finalChoice,
          teamSource: candidate.teamSource,
          personalHash: candidate.personalHash,
          teamHash: candidate.teamHash,
          decidedAt: new Date().toISOString(),
        };
        storeDirty = true;
        decisions.set(key, {
          key,
          candidate,
          choice: finalChoice,
          source: 'prompt',
        });
        continue;
      }
    }

    // Non-interactive (Hook / --silent / CI) or user skipped: never overwrite silently.
    const pendingItem: PendingConflictItem = {
      key,
      type: candidate.type,
      name: candidate.name,
      teamSource: candidate.teamSource,
      personalHash: candidate.personalHash,
      teamHash: candidate.teamHash,
      personalPath: candidate.personalPath,
      teamPath: candidate.teamPath,
      personalPreview: candidate.personalPreview,
      teamPreview: candidate.teamPreview,
      reason,
      supportsBoth: allowBoth,
      activeChoice: fallbackChoice,
      detectedAt: new Date().toISOString(),
    };
    pending.push(pendingItem);
    decisions.set(key, {
      key,
      candidate,
      choice: fallbackChoice,
      source: 'pending-fallback',
      pending: pendingItem,
    });
  }

  if (!options.dryRun) {
    if (storeDirty) {
      await saveConflictsFile(store, options.dataHome);
    }
    await savePendingConflicts(pending, options.dataHome);
  }

  return { policy, decisions, pending, promptedCount };
}
