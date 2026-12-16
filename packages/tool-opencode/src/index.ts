import type { ToolFamily } from '@soloai/tool-core/family';
import type { TokenFormat } from '@soloai/tool-core/tokens';
import { tools } from './definitions.js';
import { launch } from './launch.js';
import { readOpencodeDb } from './opencode-db.js';
import { platforms } from './sessions.js';

const tokens: Readonly<Record<'opencode-db', TokenFormat>> = { 'opencode-db': readOpencodeDb };

/** OpenCode. soloai reads no OpenCode version. */
export const family = { tools, launch, platforms, tokens, detect: {} } as const satisfies ToolFamily;
