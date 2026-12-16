import type { ToolFamily } from '@soloai/tool-core/family';
import type { TokenFormat } from '@soloai/tool-core/tokens';
import { tools } from './definitions.js';
import { detect } from './detect.js';
import { launch } from './launch.js';
import { platforms } from './sessions.js';
import { readGrokUsage } from './tokens.js';

const tokens: Readonly<Record<'grok-usage', TokenFormat>> = { 'grok-usage': readGrokUsage };

/** Grok CLI. */
export const family = { tools, launch, platforms, tokens, detect } as const satisfies ToolFamily;
