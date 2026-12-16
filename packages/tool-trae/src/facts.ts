import type { ToolFamilyFacts } from '@soloai/tool-core/family';
import { tools } from './definitions.js';

/** What every command may load of this family: its tools; it has no version detector and keeps no sessions soloai reads. */
export const facts = { tools, platforms: {}, detect: {} } as const satisfies ToolFamilyFacts;
