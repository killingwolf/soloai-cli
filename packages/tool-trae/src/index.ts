import type { ToolFamily } from '@soloai/tool-core/family';
import { tools } from './definitions.js';

/** Trae and Trae CN. soloai launches neither, keeps no sessions of them and reads no version. */
export const family = { tools, launch: {}, platforms: {}, tokens: {}, detect: {} } as const satisfies ToolFamily;
