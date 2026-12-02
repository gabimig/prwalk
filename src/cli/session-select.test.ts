import { describe, expect, it } from 'vitest';
import type { WalkthroughLink } from '../shared/protocol.js';
import { UserError } from './errors.js';
import { resolveSession } from './session-select.js';

const link = (id: string): WalkthroughLink => ({
  id,
  meta: { kind: 'patch', title: `${id} title`, headRef: '', baseRef: '' },
});
const one = [link('one')];
const two = [link('one'), link('two')];
const list = '  one  patch "one title"\n  two  patch "two title"';

describe('which walkthrough a command is for', () => {
  it.each([
    ['--session', { option: 'two', env: 'one', open: two }, 'two'],
    ['PRWALK_SESSION without --session', { env: 'two', open: two }, 'two'],
    ['the only one open', { env: '', open: one }, 'one'],
    [
      'none said, with several open',
      { open: two },
      {
        error: `2 walkthroughs are open: say which one. Repeat the command with --session <id>, the id your prwalk open printed:\n${list}`,
      },
    ],
    [
      'an id that is not open',
      { option: 'nope', open: two },
      {
        error: `There is no walkthrough "nope". Repeat the command with --session <id>, the id your prwalk open printed. Open walkthroughs:\n${list}`,
      },
    ],
    [
      'none open',
      { option: 'one', open: [] },
      { error: 'No walkthrough is open. Run prwalk open first.' },
    ],
  ] as const)('%s', (_case, input, expected) => {
    const run = () => resolveSession({ ...input, open: [...input.open] });
    if (typeof expected === 'string') expect(run()).toBe(expected);
    else expect(run).toThrow(new UserError(expected.error));
  });
});
