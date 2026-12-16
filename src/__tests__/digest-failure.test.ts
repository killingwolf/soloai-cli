import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config.js')>()),
  detectProjectConfig: vi.fn(),
  requireInit: vi.fn(),
}));

vi.mock('@soloai/shared/log', () => ({
  log: {
    debug: vi.fn(),
    dim: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    success: vi.fn(),
    warn: vi.fn(),
  },
}));

import { detectProjectConfig } from '../config.js';
import { generateDigest } from '../digest.js';
import { log } from '@soloai/shared/log';

describe('soloai digest failure', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.exitCode = undefined;
  });

  afterEach(() => {
    process.exitCode = undefined;
  });

  it('exits 1 when the digest cannot be generated', async () => {
    vi.mocked(detectProjectConfig).mockRejectedValue(new Error('Invalid soloai.yaml'));

    await generateDigest();

    expect(log.error).toHaveBeenCalledWith('Failed to generate digest: Invalid soloai.yaml');
    expect(process.exitCode).toBe(1);
  });
});
