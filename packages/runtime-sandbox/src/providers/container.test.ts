import { describe, expect, it } from 'vitest';
import { containerNamed } from './container.js';

describe('containerNamed', () => {
  const key = { run: 'r0123abcd', attempt: 'a0123abcd' };

  it.each([
    { name: 'soloai-r0123abcd-a0123abcd', named: { kind: 'place', key } },
    { name: 'soloai-r0123abcd-a0123abcd-proxy', named: { kind: 'filter', key } },
    { name: 'soloai-r0123abcd-a0123abcd-net', named: { kind: 'network', key } },
  ])('names what $name is of its attempt', ({ name, named }) => {
    expect(containerNamed(name)).toEqual(named);
  });

  it.each(['my-container', 'soloai-r0123abcd-a0123abcd-other', 'soloai-r0123abcd-proxy', 'xsoloai-r0123abcd-a0123abcd-net'])('names nothing of %s, a name soloai does not give', (name) => {
    expect(containerNamed(name)).toBeUndefined();
  });
});
