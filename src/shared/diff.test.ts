import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildDiffIndex,
  checkFocus,
  completeDiff,
  contentsNeeded,
  type DiffFile,
  diffLines,
  expansionsFor,
  fileDiffLines,
  parseDiff,
} from './diff.js';

const patch = readFileSync(new URL('../../test/fixtures/sample.diff', import.meta.url), 'utf8');
const index = buildDiffIndex(patch);

function file(path: string): DiffFile | undefined {
  return index.files.find((candidate) => candidate.path === path);
}

describe('buildDiffIndex', () => {
  it('lists an added file with its new-side range', () => {
    expect(file('src/added.ts')).toEqual({
      path: 'src/added.ts',
      status: 'added',
      binary: false,
      additions: 2,
      deletions: 0,
      hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 2 }],
    });
  });

  it('lists a modified file with the ranges of each hunk', () => {
    expect(file('src/limit.ts')).toEqual({
      path: 'src/limit.ts',
      status: 'modified',
      binary: false,
      additions: 4,
      deletions: 3,
      hunks: [
        { oldStart: 1, oldLines: 5, newStart: 1, newLines: 5 },
        { oldStart: 12, oldLines: 4, newStart: 12, newLines: 5 },
      ],
    });
  });

  it('lists a deleted file under its old path', () => {
    expect(file('src/old.ts')).toEqual({
      path: 'src/old.ts',
      status: 'deleted',
      binary: false,
      additions: 0,
      deletions: 3,
      hunks: [{ oldStart: 1, oldLines: 3, newStart: 0, newLines: 0 }],
    });
  });

  it('lists a renamed file under its new path and keeps the old one', () => {
    expect(file('src/renamed.ts')).toMatchObject({
      path: 'src/renamed.ts',
      oldPath: 'src/name.ts',
      status: 'renamed',
      additions: 1,
      deletions: 1,
    });
  });

  it('marks a binary file, which has no hunks', () => {
    expect(file('logo.png')).toEqual({
      path: 'logo.png',
      status: 'modified',
      binary: true,
      additions: 0,
      deletions: 0,
      hunks: [],
    });
  });
});

describe('fileDiffLines', () => {
  it('numbers each line with its old and new line numbers', () => {
    const hunks = fileDiffLines(patch, 'src/limit.ts');
    expect(hunks?.[1]).toEqual({
      header: '@@ -12,4 +12,5 @@ export const g = 7;',
      lines: [
        { type: 'context', old: 12, new: 12, text: 'export const h = 8;' },
        { type: 'context', old: 13, new: 13, text: 'export const i = 9;' },
        { type: 'context', old: 14, new: 14, text: 'export const j = 10;' },
        { type: 'deletion', old: 15, text: 'export const k = 11;' },
        { type: 'addition', new: 15, text: 'export const k = 12;' },
        { type: 'addition', new: 16, text: 'export const l = 13;' },
      ],
    });
  });
});

describe('checkFocus', () => {
  it('accepts a range inside one hunk of the new side', () => {
    expect(checkFocus(index, { file: 'src/limit.ts', lines: [13, 16] })).toBeUndefined();
  });

  it('rejects a file that is not in the diff and lists the files that are', () => {
    expect(checkFocus(index, { file: 'src/nope.ts', lines: [1, 1] })).toBe(
      '"src/nope.ts" is not in the diff. Files in the diff: logo.png, src/added.ts, src/limit.ts, src/old.ts, src/renamed.ts',
    );
  });

  it('rejects a range outside every hunk and lists the ranges on that side', () => {
    expect(checkFocus(index, { file: 'src/limit.ts', lines: [7, 9] })).toBe(
      'Lines 7-9 of src/limit.ts are not inside one hunk of the new side. Ranges on the new side: 1-5, 12-16.',
    );
  });

  it('rejects a range that spans two hunks', () => {
    expect(checkFocus(index, { file: 'src/limit.ts', lines: [4, 13] })).toMatch(
      /^Lines 4-13 of src\/limit\.ts are not inside one hunk of the new side\./,
    );
  });

  it('checks the old side against the old line numbers', () => {
    expect(checkFocus(index, { file: 'src/old.ts', side: 'old', lines: [1, 3] })).toBeUndefined();
    expect(checkFocus(index, { file: 'src/old.ts', lines: [1, 3] })).toBe(
      'Lines 1-3 of src/old.ts are not inside one hunk of the new side. Ranges on the new side: none. Try the old side.',
    );
  });

  it('rejects a binary file', () => {
    expect(checkFocus(index, { file: 'logo.png', lines: [1, 1] })).toBe(
      'logo.png is a binary file: it has no lines to focus on.',
    );
  });
});

/** src/limit.ts of sample.diff, whole, on each side. */
const LIMIT_TAIL = [
  'b = 2',
  'c = 3',
  'd = 4',
  'e = 5',
  'f = 6',
  'g = 7',
  'h = 8',
  'i = 9',
  'j = 10',
]
  .map((assignment) => `export const ${assignment};`)
  .join('\n');
const LIMIT_OLD = `export function limit(n: number) {\n  return n;\n}\n\nexport const a = 1;\n${LIMIT_TAIL}\nexport const k = 11;\n`;
const LIMIT_NEW = `export function limit(n: number, max = 10) {\n  return Math.min(n, max);\n}\n\nexport const a = 1;\n${LIMIT_TAIL}\nexport const k = 12;\nexport const l = 13;\n`;

describe('focus outside a hunk', () => {
  it('says which side of which file has to be read: none inside a hunk or where reading cannot help', () => {
    expect(contentsNeeded(index, { file: 'src/limit.ts', lines: [13, 16] })).toBeUndefined();
    expect(contentsNeeded(index, { file: 'src/limit.ts', lines: [4, 13] })).toEqual({
      path: 'src/limit.ts',
      side: 'new',
    });
    // The old side of a renamed file is read under its old path.
    expect(contentsNeeded(index, { file: 'src/renamed.ts', side: 'old', lines: [1, 2] })).toEqual({
      path: 'src/name.ts',
      side: 'old',
    });
    expect(contentsNeeded(index, { file: 'src/other.ts', lines: [1, 2] })).toEqual({
      path: 'src/other.ts',
      side: 'new',
    });
    expect(
      contentsNeeded(index, { file: 'src/other.ts', side: 'old', lines: [1, 2] }),
    ).toBeUndefined();
    expect(contentsNeeded(index, { file: 'logo.png', lines: [1, 1] })).toBeUndefined();
    expect(contentsNeeded(index, { file: 'src/added.ts', lines: [3, 4] })).toBeUndefined();
  });

  it('with the files read, accepts a range that fits and says how long the file is or why it cannot be read', () => {
    const lengths = (path: string) =>
      path === 'src/limit.ts' ? 16 : path === 'src/other.ts' ? 'It cannot be read.' : undefined;

    expect(checkFocus(index, { file: 'src/limit.ts', lines: [4, 13] }, lengths)).toBeUndefined();
    expect(checkFocus(index, { file: 'src/limit.ts', lines: [10, 20] }, lengths)).toBe(
      'Lines 10-20 of src/limit.ts go past its end: it has 16 lines on the new side.',
    );
    expect(checkFocus(index, { file: 'src/other.ts', lines: [1, 2] }, lengths)).toBe(
      '"src/other.ts" is not in the diff. Files in the diff: logo.png, src/added.ts, src/limit.ts, src/old.ts, src/renamed.ts. It cannot be read.',
    );
  });
});

describe('completeDiff', () => {
  const partial = () => {
    const found = parseDiff(patch).find(({ file }) => file.path === 'src/limit.ts');
    if (found === undefined) throw new Error('fixture changed');
    return found.metadata;
  };

  it('keeps the hunks and the line numbers of the patch, with the whole files behind them', () => {
    const metadata = partial();
    const full = completeDiff(metadata, { old: LIMIT_OLD, new: LIMIT_NEW });

    expect(full.isPartial).toBe(false);
    expect(full.additionLines).toHaveLength(16);
    const ranges = (hunks: typeof metadata.hunks) =>
      hunks.map((hunk) => [
        hunk.deletionStart,
        hunk.deletionCount,
        hunk.additionStart,
        hunk.additionCount,
      ]);
    expect(ranges(full.hunks)).toEqual(ranges(metadata.hunks));
    expect(diffLines(full)).toEqual(diffLines(metadata));
  });

  it('refuses files that do not match the patch', () => {
    expect(() =>
      completeDiff(partial(), { old: LIMIT_OLD, new: LIMIT_NEW.replace('a = 1', 'a = 2') }),
    ).toThrow('src/limit.ts has changed since the diff was taken');
  });
});

describe('expansionsFor', () => {
  // src/limit.ts on the new side: hunks at 1-5 and 12-16, here in a file of 30 lines.
  const hunks = file('src/limit.ts')?.hunks ?? [];

  it('opens the gaps a range crosses from the hunk it touches, and no more', () => {
    expect(expansionsFor(hunks, 'new', [4, 13], 30)).toEqual([
      { hunk: 1, direction: 'down', lines: 6 },
    ]);
    expect(expansionsFor(hunks, 'new', [3, 7], 30)).toEqual([
      { hunk: 1, direction: 'up', lines: 2 },
    ]);
    // Past the last hunk, from it down to the end of the range.
    expect(expansionsFor(hunks, 'new', [20, 22], 30)).toEqual([
      { hunk: 2, direction: 'up', lines: 6 },
    ]);
    expect(expansionsFor(hunks, 'new', [13, 15], 30)).toEqual([]);
  });
});
