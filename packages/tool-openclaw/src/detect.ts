import type { VersionDetector } from '@soloai/tool-core/detect';

/** How soloai reads the version of OpenClaw. */
export const detect = {
  openclaw: { probe: ['openclaw', '--version'], read: (raw) => raw.match(/^([\d.]+)/)?.[1] ?? '' },
} as const satisfies Record<string, VersionDetector>;
