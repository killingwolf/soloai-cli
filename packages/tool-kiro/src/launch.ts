import { readPlainReply, type LaunchAdapter } from '@soloai/tool-core/launch';


/** How soloai launches Kiro CLI headless. */
export const launch = {
  kiro: {
    executable: 'kiro-cli',
    call: { evidence: 'docs', prompt: 'argv', args: ({ prompt }) => ['chat', '--no-interactive', prompt], read: readPlainReply },
  },
} as const satisfies Record<string, LaunchAdapter>;
