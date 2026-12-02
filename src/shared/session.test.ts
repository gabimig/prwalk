import { describe, expect, it } from 'vitest';
import { type SessionMeta, walkthroughId } from './session.js';

const pr: SessionMeta = {
  kind: 'github',
  title: 'Limit',
  number: 482,
  headRef: 'x',
  baseRef: 'main',
};
const local = (headRef: string): SessionMeta => ({
  kind: 'local',
  title: headRef,
  headRef,
  baseRef: 'main',
});
const patch: SessionMeta = { kind: 'patch', title: 'Any title', headRef: '', baseRef: '' };

describe('walkthrough id', () => {
  it.each([
    ['a PR, by its number', pr, 'https://github.com/a/b/pull/482', [], 'pr-482'],
    [
      'local changes, by the branch',
      local('feat/14-Several_walks'),
      '/repo\nmain\nfeat',
      [],
      'feat-14-several-walks',
    ],
    [
      'a patch, by the file name without its extension',
      patch,
      '/tmp/My Example.diff',
      [],
      'my-example',
    ],
    ['a name with nothing usable', local('…/—'), '/repo\nmain\nx', [], 'walkthrough'],
    ['a long name, cut to 40 characters', local('a'.repeat(50)), '/repo', [], 'a'.repeat(40)],
    ['an id another origin has, with a suffix', pr, 'pr-url', ['pr-482', 'pr-482-2'], 'pr-482-3'],
    [
      'a long id taken, cut to fit the suffix',
      local('b'.repeat(50)),
      '/r',
      ['b'.repeat(40)],
      `${'b'.repeat(38)}-2`,
    ],
  ] as const)('for %s', (_case, meta, key, taken, id) => {
    expect(walkthroughId(meta, key, new Set(taken))).toBe(id);
  });
});
