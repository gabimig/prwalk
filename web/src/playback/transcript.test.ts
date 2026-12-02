import { describe, expect, it } from 'vitest';
import type { Script } from '../../../src/shared/script.js';
import {
  canReplay,
  cutTranscript,
  recordAnswer,
  recordSentence,
  type TranscriptBlock,
} from './transcript.js';

const card = { heading: 'h', items: [] };
const script: Script = {
  version: 1,
  lang: 'en',
  level: 'overview',
  steps: [
    { id: 'a', title: 'A', card, say: ['a0', 'a1'] },
    { id: 'b', title: 'B', card, say: ['b0', 'b1'] },
  ],
};

const said = (positions: [number, number][], from: TranscriptBlock[] = []) =>
  positions.reduce(
    (blocks, [step, sentence]) => recordSentence(blocks, script, { step, sentence }),
    from,
  );

describe('transcript', () => {
  it('keeps the sentence index of each line, also with an answer in between', () => {
    const answered = recordAnswer(said([[0, 0]]), script, 0, { text: 'yes', resume: true });
    expect(said([[0, 1]], answered)[0]?.lines).toEqual([
      { kind: 'sentence', sentence: 0, text: 'a0' },
      { kind: 'answer', text: 'yes' },
      { kind: 'sentence', sentence: 1, text: 'a1' },
    ]);
  });

  it('replaying a line cuts the history back to it, and it grows again from there', () => {
    const answered = recordAnswer(
      said([
        [0, 0],
        [0, 1],
        [1, 0],
      ]),
      script,
      1,
      { text: 'yes', resume: true },
    );
    const history = said([[1, 1]], answered);
    // The second sentence of step A: step B and its answer go.
    expect(said([[0, 1]], cutTranscript(history, 0, 1))).toEqual(
      said([
        [0, 0],
        [0, 1],
      ]),
    );
    // The first line of step B: its block stays, and the sentence goes back into it.
    expect(said([[1, 0]], cutTranscript(history, 1, 0))).toEqual(
      said([
        [0, 0],
        [0, 1],
        [1, 0],
      ]),
    );
  });

  it('replays only a line the script still says at its place', () => {
    const history = said([[0, 0]]);
    const block = history[0] as TranscriptBlock;
    expect(canReplay(script, block, 0)).toBe(true);
    const replaced = { ...script, steps: [{ ...script.steps[0], say: ['other'] }] } as Script;
    expect(canReplay(replaced, block, 0)).toBe(false);
  });
});
