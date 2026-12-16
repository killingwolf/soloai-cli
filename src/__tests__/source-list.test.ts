import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';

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

import { sourceList } from '../source.js';
import { log } from '@soloai/shared/log';

describe('soloai source list', () => {
  let home: string;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'soloai-source-list-'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    vi.clearAllMocks();
    process.exitCode = undefined;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    process.exitCode = undefined;
    fs.rmSync(home, { recursive: true, force: true });
  });

  function userConfig(repoPath: string): void {
    fs.mkdirSync(path.join(home, '.soloai'), { recursive: true });
    fs.writeFileSync(path.join(home, '.soloai', 'config.yaml'), YAML.stringify({
      repo: { localPath: repoPath, remote: 'https://example.test/acme/team.git' },
      username: 'tester',
      scope: 'user',
    }));
  }

  it('reports an invalid soloai.yaml instead of "No sources configured"', async () => {
    const repoPath = path.join(home, 'team-repo');
    fs.mkdirSync(repoPath);
    fs.writeFileSync(path.join(repoPath, 'soloai.yaml'), 'team: [unclosed\n');
    userConfig(repoPath);

    await expect(sourceList()).rejects.toThrow(/could not be read/);

    expect(log.info).not.toHaveBeenCalledWith(expect.stringContaining('No sources configured'));
  });

  it('still lists no sources when soloai is not initialized', async () => {
    await sourceList();

    expect(log.info).toHaveBeenCalledWith(expect.stringContaining('No sources configured'));
    expect(process.exitCode).toBeUndefined();
  });
});
