import { describe, it, expect } from 'vitest';
import { invokesRecall } from '../recall-adoption.js';

describe('invokesRecall npx value options', () => {
  it.each([
    ['soloai recall "q"', true],
    ['soloai -v recall "q"', true],
    ['npx -y soloai-cli@0.22.0 --verbose recall "q"', true],
    ['npx -p soloai-cli soloai recall "q"', true],
    ['npx --package soloai-cli@0.22.0 soloai recall "q"', true],
    ['npx -p soloai-cli soloai --verbose recall "q"', true],
    ['codex exec "run soloai recall q"', false],
  ])('%s -> %s', (cmd, want) => {
    expect(invokesRecall(cmd)).toBe(want);
  });
});
