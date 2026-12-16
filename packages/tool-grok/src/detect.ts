import type { VersionDetector } from '@soloai/tool-core/detect';

/** How soloai reads the version of grok. `grok --version` prints `grok 1.0.77`. */
export const detect = {
  grok: { probe: ['grok', '--version'], read: (raw) => raw.match(/\d+\.\d+\.\d+/)?.[0] ?? '' },
} as const satisfies Record<string, VersionDetector>;
