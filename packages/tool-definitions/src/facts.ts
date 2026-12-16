import type { ToolFamilyFacts } from '@soloai/tool-core/family';
import { facts as claude } from '@soloai/tool-claude/facts';
import { facts as codex } from '@soloai/tool-codex/facts';
import { facts as qoder } from '@soloai/tool-qoder/facts';
import { facts as joycode } from '@soloai/tool-joycode/facts';
import { facts as pi } from '@soloai/tool-pi/facts';
import { facts as codebuddy } from '@soloai/tool-codebuddy/facts';
import { facts as kiro } from '@soloai/tool-kiro/facts';
import { facts as trae } from '@soloai/tool-trae/facts';
import { facts as zcode } from '@soloai/tool-zcode/facts';
import { facts as openclaw } from '@soloai/tool-openclaw/facts';
import { facts as hermes } from '@soloai/tool-hermes/facts';
import { facts as dsh } from '@soloai/tool-dsh/facts';
import { facts as muse } from '@soloai/tool-muse/facts';
import { facts as copilot } from '@soloai/tool-copilot/facts';
import { facts as opencode } from '@soloai/tool-opencode/facts';
import { facts as agy } from '@soloai/tool-agy/facts';
import { facts as grok } from '@soloai/tool-grok/facts';
import { facts as cursor } from '@soloai/tool-cursor/facts';

/**
 * Every built-in tool family's facts: its tools and its session platforms, with no adapter, launch profile or schema.
 * This is what every command loads (soloai/family-facts); the families themselves (`BUILT_IN_TOOLS`) load where first used.
 */
export const BUILT_IN_FACTS = { claude, codex, qoder, joycode, pi, codebuddy, kiro, trae, zcode, openclaw, hermes, dsh, muse, copilot, opencode, agy, grok, cursor } as const satisfies Readonly<Record<string, ToolFamilyFacts>>;
