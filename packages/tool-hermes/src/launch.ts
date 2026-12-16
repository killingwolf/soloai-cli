import { readPlainReply, type LaunchAdapter } from '@soloai/tool-core/launch';


/** How soloai launches Hermes headless. */
export const launch = {
  hermes: {
    call: { evidence: 'source', prompt: 'argv', args: ({ prompt }) => ['-z', prompt], read: readPlainReply },
  },
} as const satisfies Record<string, LaunchAdapter>;
