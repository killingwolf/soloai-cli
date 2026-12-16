import { readFile, unlink } from 'node:fs/promises';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  getConflictsPath,
  getPendingConflictsPath,
  type ConflictPolicy,
} from '../types.js';
import { writeFileAtomic } from '../utils/fs.js';
import {
  ConflictsFileSchema,
  PendingConflictsFileSchema,
  type ConflictChoice,
  type ConflictReason,
  type ConflictResolutionEntry,
  type ConflictsFile,
  type PendingConflictItem,
  type PendingConflictsFile,
} from './types.js';

export async function loadConflictsFile(dataHome?: string): Promise<ConflictsFile> {
  const filePath = getConflictsPath(dataHome);
  try {
    const raw = await readFile(filePath, 'utf-8');
    const parsed = parseYaml(raw);
    const validated = ConflictsFileSchema.safeParse(parsed);
    if (validated.success) return validated.data;
  } catch {
    // Missing or unreadable file falls back to default policy ('ask')
  }
  return { version: 1, policy: 'ask', resolutions: {} };
}

export async function saveConflictsFile(store: ConflictsFile, dataHome?: string): Promise<void> {
  const filePath = getConflictsPath(dataHome);
  const content = stringifyYaml({
    version: 1,
    policy: store.policy,
    resolutions: store.resolutions,
  });
  await writeFileAtomic(filePath, content);
}

export async function loadPendingConflicts(dataHome?: string): Promise<PendingConflictsFile> {
  const filePath = getPendingConflictsPath(dataHome);
  try {
    const raw = await readFile(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    const validated = PendingConflictsFileSchema.safeParse(parsed);
    if (validated.success) return validated.data;
  } catch {
    // Missing file means zero pending conflicts
  }
  return { version: 1, updatedAt: new Date(0).toISOString(), items: [] };
}

export async function savePendingConflicts(
  items: PendingConflictItem[],
  dataHome?: string,
): Promise<void> {
  const filePath = getPendingConflictsPath(dataHome);
  if (items.length === 0) {
    await unlink(filePath).catch(() => {});
    return;
  }
  const payload: PendingConflictsFile = {
    version: 1,
    updatedAt: new Date().toISOString(),
    items,
  };
  await writeFileAtomic(filePath, `${JSON.stringify(payload, null, 2)}\n`);
}

export function classifyConflictStaleness(
  existing: ConflictResolutionEntry | undefined,
  personalHash: string,
  teamHash: string,
): { matched: true } | { matched: false; reason: ConflictReason } {
  if (!existing) return { matched: false, reason: 'new' };
  const pChanged = existing.personalHash !== personalHash;
  const tChanged = existing.teamHash !== teamHash;
  if (!pChanged && !tChanged) return { matched: true };
  if (pChanged && tChanged) return { matched: false, reason: 'both-changed' };
  return { matched: false, reason: pChanged ? 'personal-changed' : 'team-changed' };
}

export async function recordConflictResolution(
  key: string,
  entry: {
    choice: ConflictChoice;
    teamSource: string;
    personalHash: string;
    teamHash: string;
  },
  dataHome?: string,
): Promise<ConflictsFile> {
  const store = await loadConflictsFile(dataHome);
  store.resolutions[key] = {
    ...entry,
    decidedAt: new Date().toISOString(),
  };
  await saveConflictsFile(store, dataHome);

  // Remove resolved item from pending-conflicts.json if present
  const pending = await loadPendingConflicts(dataHome);
  const remaining = pending.items.filter((item) => item.key !== key);
  if (remaining.length !== pending.items.length) {
    await savePendingConflicts(remaining, dataHome);
  }
  return store;
}

export async function setConflictPolicy(
  policy: ConflictPolicy,
  dataHome?: string,
): Promise<ConflictsFile> {
  const store = await loadConflictsFile(dataHome);
  store.policy = policy;
  await saveConflictsFile(store, dataHome);
  return store;
}

export async function resetConflictResolutions(
  key?: string,
  dataHome?: string,
): Promise<number> {
  const store = await loadConflictsFile(dataHome);
  let removed = 0;
  if (key) {
    if (key in store.resolutions) {
      delete store.resolutions[key];
      removed = 1;
    }
  } else {
    removed = Object.keys(store.resolutions).length;
    store.resolutions = {};
  }
  if (removed > 0) {
    await saveConflictsFile(store, dataHome);
  }
  return removed;
}
