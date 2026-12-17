import { type FileDiffMetadata, hydratePartialDiff, processFile } from '@pierre/diffs';
import type { Focus } from './script.js';

/**
 * What an agent needs from a diff to write a walkthrough script: which files changed and which
 * line ranges each hunk covers. Parsing is delegated to @pierre/diffs, the library the viewer
 * renders with, so line numbers here match the ones on screen by construction.
 */

export type DiffHunk = { oldStart: number; oldLines: number; newStart: number; newLines: number };

export type DiffFile = {
  /** New path; for a deleted file, the old one. */
  path: string;
  /** Only for renamed files. */
  oldPath?: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  binary: boolean;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
};

export type DiffIndex = { files: DiffFile[] };

export type DiffLine =
  | { type: 'context'; old: number; new: number; text: string }
  | { type: 'deletion'; old: number; text: string }
  | { type: 'addition'; new: number; text: string };

export type DiffLinesHunk = { header: string; lines: DiffLine[] };

const STATUS: Record<FileDiffMetadata['type'], DiffFile['status']> = {
  new: 'added',
  change: 'modified',
  deleted: 'deleted',
  'rename-pure': 'renamed',
  'rename-changed': 'renamed',
};

const BINARY_MARKER = /^(Binary files .* differ|GIT binary patch)$/m;

/** Each file of a unified git diff, with the parsed form @pierre/diffs renders. */
export type ParsedDiffFile = { file: DiffFile; metadata: FileDiffMetadata };

/** Parses a unified git diff file by file. Throws if the patch is malformed. */
export function parseDiff(patch: string): ParsedDiffFile[] {
  return parseFiles(patch).map(({ raw, metadata }) => ({
    file: toDiffFile(raw, metadata),
    metadata,
  }));
}

/** Builds the index of a unified git diff. Throws if the patch is malformed. */
export function buildDiffIndex(patch: string): DiffIndex {
  return { files: parseDiff(patch).map(({ file }) => file) };
}

/** The lines of one file in the diff, numbered on both sides, or undefined if it is not there. */
export function fileDiffLines(patch: string, path: string): DiffLinesHunk[] | undefined {
  const found = parseDiff(patch).find(({ file }) => file.path === path);
  return found === undefined ? undefined : diffLines(found.metadata);
}

/** The lines of each hunk of a parsed file, numbered on both sides. */
export function diffLines(metadata: FileDiffMetadata): DiffLinesHunk[] {
  return metadata.hunks.map((hunk) => {
    const lines: DiffLine[] = [];
    let oldNumber = hunk.deletionStart;
    let newNumber = hunk.additionStart;
    for (const block of hunk.hunkContent) {
      if (block.type === 'context') {
        for (let offset = 0; offset < block.lines; offset++) {
          const text = clean(metadata.additionLines[block.additionLineIndex + offset]);
          lines.push({ type: 'context', old: oldNumber++, new: newNumber++, text });
        }
        continue;
      }
      for (let offset = 0; offset < block.deletions; offset++) {
        const text = clean(metadata.deletionLines[block.deletionLineIndex + offset]);
        lines.push({ type: 'deletion', old: oldNumber++, text });
      }
      for (let offset = 0; offset < block.additions; offset++) {
        const text = clean(metadata.additionLines[block.additionLineIndex + offset]);
        lines.push({ type: 'addition', new: newNumber++, text });
      }
    }
    const context = hunk.hunkContext ? ` ${hunk.hunkContext}` : '';
    const header = `@@ -${hunk.deletionStart},${hunk.deletionCount} +${hunk.additionStart},${hunk.additionCount} @@${context}`;
    return { header, lines };
  });
}

/** Both sides of a file, whole; null for a side the file does not have. */
export type FileSides = { old: string | null; new: string | null };

/**
 * The parsed file of a patch with the whole files behind it, so the viewer can show the lines
 * between hunks. The hunks, and so every line number, stay the patch's: nothing is diffed again.
 * Files that already come whole in the patch (added, deleted) are returned as they are. Throws
 * if the files do not match the patch, for instance because the working tree changed since.
 */
export function completeDiff(metadata: FileDiffMetadata, sides: FileSides): FileDiffMetadata {
  const { type } = metadata;
  if (
    !metadata.isPartial ||
    (type !== 'change' && type !== 'rename-changed' && type !== 'rename-pure')
  ) {
    return metadata;
  }
  const file = (contents: string | null, side: string) => {
    if (contents === null) throw new Error(`${metadata.name} has no ${side} side to complete.`);
    return { name: metadata.name, contents };
  };
  const full =
    type === 'rename-pure'
      ? hydratePartialDiff('clone', metadata, { oldFile: null, newFile: file(sides.new, 'new') })
      : hydratePartialDiff('clone', metadata, {
          oldFile: file(sides.old, 'old'),
          newFile: file(sides.new, 'new'),
        });
  if (JSON.stringify(diffLines(full)) !== JSON.stringify(diffLines(metadata))) {
    throw new Error(`${metadata.name} has changed since the diff was taken.`);
  }
  return full;
}

/** Which side of which file has to be read to show a focus. */
export type ContentsNeeded = { path: string; side: 'new' | 'old' };

/**
 * The file to read (and on which side) to show `focus` beyond the lines of the diff: undefined
 * when its range is inside one hunk, or when reading would not help (a binary file, the missing
 * side of an added or deleted file, which come whole in the diff anyway, or the old side of a
 * file the diff does not touch). The old side of a renamed file is read under its old path.
 */
export function contentsNeeded(index: DiffIndex, focus: Focus): ContentsNeeded | undefined {
  if (checkFocus(index, focus) === undefined) return undefined;
  const side = focus.side ?? 'new';
  const file = index.files.find((candidate) => candidate.path === focus.file);
  if (file === undefined) return side === 'new' ? { path: focus.file, side } : undefined;
  if (file.binary || (file.status !== 'modified' && file.status !== 'renamed')) return undefined;
  return { path: side === 'old' ? (file.oldPath ?? file.path) : file.path, side };
}

/**
 * How many lines a file has on a side, once read: a number, or a sentence saying why it cannot
 * be read. Undefined when it has not been read.
 */
export type FileLengths = (path: string, side: 'new' | 'old') => number | string | undefined;

/**
 * Whether `focus` can be shown: its file is in the diff and the whole range falls inside one hunk
 * of its side (new by default). Returns the reason it cannot, naming the ranges that can.
 *
 * With `lengths`, the files read for the walkthrough (see contentsNeeded), a range outside the
 * hunks, or in a file the diff does not touch, is shown if it fits in the file.
 */
export function checkFocus(
  index: DiffIndex,
  focus: Focus,
  lengths?: FileLengths,
): string | undefined {
  const problem = checkInHunk(index, focus);
  if (problem === undefined || lengths === undefined) return problem;
  const needed = contentsNeeded(index, focus);
  const length = needed && lengths(needed.path, needed.side);
  if (needed === undefined || length === undefined) return problem;
  if (typeof length === 'string') return `${problem}${problem.endsWith('.') ? '' : '.'} ${length}`;
  const [start, end] = focus.lines;
  if (end <= length) return undefined;
  return `Lines ${start}-${end} of ${focus.file} go past its end: it has ${length} lines on the ${needed.side} side.`;
}

/**
 * Where a range of one side that is not all inside the hunks has to be opened up to be seen
 * whole: for each gap between hunks it crosses (the one past the last hunk is number
 * `hunks.length`), how many lines to reveal and from where: `up` from the top of the gap (just
 * after the hunk above, or the start of the file), `down` from its bottom (just before the hunk
 * below). `total` is how many lines the file has on that side.
 */
export function expansionsFor(
  hunks: DiffHunk[],
  side: 'new' | 'old',
  [start, end]: [number, number],
  total: number,
): { hunk: number; direction: 'up' | 'down'; lines: number }[] {
  const expansions: { hunk: number; direction: 'up' | 'down'; lines: number }[] = [];
  let previousLast = 0;
  for (let index = 0; index <= hunks.length; index++) {
    const hunk = hunks[index];
    const [first, count] =
      hunk === undefined
        ? [total + 1, 0]
        : side === 'new'
          ? [hunk.newStart, hunk.newLines]
          : [hunk.oldStart, hunk.oldLines];
    // A hunk with no lines on this side sits just after line `first`.
    const gapEnd = count === 0 && hunk !== undefined ? first : first - 1;
    const gapStart = previousLast + 1;
    previousLast = count === 0 ? first : first + count - 1;
    const from = Math.max(start, gapStart);
    const to = Math.min(end, gapEnd);
    if (from > to) continue;
    const up = to - gapStart + 1;
    const down = gapEnd - from + 1;
    expansions.push(
      hunk !== undefined && down <= up
        ? { hunk: index, direction: 'down', lines: down }
        : { hunk: index, direction: 'up', lines: up },
    );
  }
  return expansions;
}

function checkInHunk(index: DiffIndex, focus: Focus): string | undefined {
  const file = index.files.find((candidate) => candidate.path === focus.file);
  if (file === undefined) {
    const paths = index.files.map((candidate) => candidate.path).join(', ');
    return `${JSON.stringify(focus.file)} is not in the diff. Files in the diff: ${paths}`;
  }
  if (file.binary) return `${file.path} is a binary file: it has no lines to focus on.`;
  const side = focus.side ?? 'new';
  const [start, end] = focus.lines;
  const ranges = hunkRanges(file, side);
  if (ranges.some(([first, last]) => first <= start && end <= last)) return undefined;
  const other = side === 'new' ? 'old' : 'new';
  const listed = ranges.length === 0 ? 'none' : ranges.map(([a, b]) => `${a}-${b}`).join(', ');
  const hint =
    ranges.length === 0 && hunkRanges(file, other).length > 0 ? ` Try the ${other} side.` : '';
  return `Lines ${start}-${end} of ${file.path} are not inside one hunk of the ${side} side. Ranges on the ${side} side: ${listed}.${hint}`;
}

/** The first and last line each hunk covers on one side; hunks with no lines there are left out. */
function hunkRanges(file: DiffFile, side: 'new' | 'old'): [number, number][] {
  return file.hunks.flatMap((hunk) => {
    const [first, count] =
      side === 'new' ? [hunk.newStart, hunk.newLines] : [hunk.oldStart, hunk.oldLines];
    return count === 0 ? [] : [[first, first + count - 1] as [number, number]];
  });
}

// Split per file ourselves (as @pierre/diffs does) so each file keeps its raw text, which is
// where git says a file is binary; the library does not report that.
function parseFiles(patch: string): { raw: string; metadata: FileDiffMetadata }[] {
  const parsed: { raw: string; metadata: FileDiffMetadata }[] = [];
  for (const raw of patch.split(/(?=^diff --git )/m)) {
    if (!raw.startsWith('diff --git ')) continue;
    const metadata = processFile(raw, { isGitDiff: true, throwOnError: true });
    if (metadata !== undefined) parsed.push({ raw, metadata });
  }
  return parsed;
}

function toDiffFile(raw: string, metadata: FileDiffMetadata): DiffFile {
  const status = STATUS[metadata.type];
  const file: DiffFile = {
    path: status === 'deleted' ? (metadata.prevName ?? metadata.name) : metadata.name,
    status,
    binary: BINARY_MARKER.test(raw),
    additions: 0,
    deletions: 0,
    hunks: [],
  };
  if (status === 'renamed' && metadata.prevName !== undefined) file.oldPath = metadata.prevName;
  for (const hunk of metadata.hunks) {
    file.additions += hunk.additionLines;
    file.deletions += hunk.deletionLines;
    file.hunks.push({
      oldStart: hunk.deletionStart,
      oldLines: hunk.deletionCount,
      newStart: hunk.additionStart,
      newLines: hunk.additionCount,
    });
  }
  return file;
}

function clean(line: string | undefined): string {
  return (line ?? '').replace(/\r?\n$/, '');
}
