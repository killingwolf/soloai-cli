import { z } from 'zod';
import { ConflictPolicySchema } from '../types.js';

export const ConflictResourceTypeSchema = z.enum([
  'skill',
  'rule',
  'agent',
  'mcp',
  'env',
  'model',
  'workflow',
  'scorer',
  'hook',
  'instructions',
]);
export type ConflictResourceType = z.infer<typeof ConflictResourceTypeSchema>;

export const ConflictChoiceSchema = z.enum(['personal', 'team', 'both']);
export type ConflictChoice = z.infer<typeof ConflictChoiceSchema>;

/** Resource types where personal (`<name>`) and team (`<teamSource>-<name>`) copies can coexist. */
export const BOTH_CAPABLE_TYPES = new Set<ConflictResourceType>([
  'skill',
  'rule',
  'agent',
  'workflow',
  'scorer',
]);

export function supportsBothChoice(type: ConflictResourceType): boolean {
  return BOTH_CAPABLE_TYPES.has(type);
}

export function conflictKey(type: ConflictResourceType, name: string): string {
  return `${type}:${name}`;
}

export const ConflictResolutionEntrySchema = z.object({
  choice: ConflictChoiceSchema,
  teamSource: z.string().min(1),
  personalHash: z.string().min(1),
  teamHash: z.string().min(1),
  decidedAt: z.string().min(1),
});
export type ConflictResolutionEntry = z.infer<typeof ConflictResolutionEntrySchema>;

export const ConflictsFileSchema = z.object({
  version: z.literal(1).default(1),
  policy: ConflictPolicySchema.default('ask'),
  resolutions: z.record(z.string(), ConflictResolutionEntrySchema).default({}),
});
export type ConflictsFile = z.infer<typeof ConflictsFileSchema>;

export const ConflictReasonSchema = z.enum([
  'new',
  'personal-changed',
  'team-changed',
  'both-changed',
]);
export type ConflictReason = z.infer<typeof ConflictReasonSchema>;

export const PendingConflictItemSchema = z.object({
  key: z.string().min(1),
  type: ConflictResourceTypeSchema,
  name: z.string().min(1),
  teamSource: z.string().min(1),
  personalHash: z.string().min(1),
  teamHash: z.string().min(1),
  personalPath: z.string(),
  teamPath: z.string(),
  personalPreview: z.string().default(''),
  teamPreview: z.string().default(''),
  reason: ConflictReasonSchema,
  supportsBoth: z.boolean(),
  activeChoice: ConflictChoiceSchema,
  detectedAt: z.string().min(1),
});
export type PendingConflictItem = z.infer<typeof PendingConflictItemSchema>;

export const PendingConflictsFileSchema = z.object({
  version: z.literal(1).default(1),
  updatedAt: z.string().min(1),
  items: z.array(PendingConflictItemSchema).default([]),
});
export type PendingConflictsFile = z.infer<typeof PendingConflictsFileSchema>;

export interface ConflictCandidate {
  type: ConflictResourceType;
  name: string;
  teamSource: string;
  personalHash: string;
  teamHash: string;
  personalPath: string;
  teamPath: string;
  personalPreview: string;
  teamPreview: string;
}

export interface ConflictDecision {
  key: string;
  candidate: ConflictCandidate;
  choice: ConflictChoice;
  source: 'cached' | 'policy' | 'prompt' | 'pending-fallback';
  pending?: PendingConflictItem;
}
