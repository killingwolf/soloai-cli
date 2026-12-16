import type { ToolFamily } from '@soloai/tool-core/family';
import { tools } from './definitions.js';
import { detect } from './detect.js';

/** DeepSeek Harness. soloai launches no dsh and keeps no dsh sessions. */
export const family = { tools, launch: {}, platforms: {}, tokens: {}, detect } as const satisfies ToolFamily;
