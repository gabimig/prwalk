import type { FileDiffLoadedFiles, FileDiffMetadata, SelectedLineRange } from '@pierre/diffs';
import { CodeView, type CodeViewHandle } from '@pierre/diffs/react';
import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import {
  checkFocus,
  completeDiff,
  type DiffFile,
  expansionsFor,
  type FileSides,
} from '../../src/shared/diff.js';
import type { ViewerFocus } from '../../src/shared/protocol.js';
import type { ReadFile } from './connection.js';
import { useTexts } from './i18n.js';
import { StatusTag } from './StatusTag.js';

// Rendered inside the library's shadow root, where the page's custom properties still apply.
// Dims every line outside the selection and frames the selection in the focus colour: a bar
// between the line numbers and the code, a thin edge around the range and bold numbers. The
// lines keep their own background, so a deleted line stays red and an added one green inside
// the focus, and the focus never depends on telling one hue from another.
const FOCUS_CSS = `
:host { --diffs-selection-base: var(--focus); --diffs-selection-number-fg: var(--focus); }
[data-line], [data-column-number] { transition: opacity .35s; }
[data-line]:not([data-selected-line]), [data-column-number]:not([data-selected-line]) { opacity: .32; }
[data-selected-line] { --diffs-computed-selected-line-bg: var(--diffs-computed-diff-line-bg); }
[data-column-number][data-selected-line] { font-weight: 600; --edge: inset -3px 0 0 var(--focus); }
[data-line][data-selected-line] { --edge: inset -1px 0 0 var(--focus); }
[data-selected-line] { box-shadow: var(--edge); }
[data-selected-line='first'] { box-shadow: var(--edge), inset 0 1px 0 var(--focus); }
[data-selected-line='last'] { box-shadow: var(--edge), inset 0 -1px 0 var(--focus); }
[data-selected-line='single'] { box-shadow: var(--edge), inset 0 1px 0 var(--focus), inset 0 -1px 0 var(--focus); }
`;

const BASE_OPTIONS = {
  diffStyle: 'unified',
  theme: { light: 'github-light', dark: 'github-dark' },
  themeType: 'system',
  disableFileHeader: true,
} as const;

type Handle = CodeViewHandle<undefined, undefined>;

type Props = {
  file: DiffFile;
  metadata: FileDiffMetadata;
  focus?: ViewerFocus | undefined;
  /** A short label next to the file name: why this file is being shown. */
  note?: string | undefined;
  /** A tag saying this is not a step of the script, like "Answer". */
  label?: string | undefined;
  /** Reads whole files, to show the code between the hunks; without it, only the diff's lines. */
  readFile?: ReadFile | undefined;
};

/**
 * One file of the diff with its header; with a focus, its range highlighted and centred. With
 * whole files to read, the gaps between hunks can be opened up (the library's controls), and a
 * focus that goes beyond the hunks opens up the lines it needs.
 */
export function FileView({ file, metadata, focus, note, label, readFile }: Props) {
  const t = useTexts();
  const view = useRef<Handle>(null);
  const section = useRef<HTMLElement>(null);
  const range = useRange(focus);
  // Whole files for a focus beyond the hunks; until they arrive (or if they cannot be read), the
  // file is shown as the patch has it.
  const beyond = focus !== undefined && checkFocus({ files: [file] }, focus) !== undefined;
  const [completed, setCompleted] = useState<{ from: FileDiffMetadata; full: FileDiffMetadata }>();
  const full = completed?.from === metadata ? completed.full : undefined;
  useEffect(() => {
    if (!beyond || readFile === undefined || full !== undefined) return;
    let live = true;
    completeFile(file, metadata, readFile).then(
      (result) => live && setCompleted({ from: metadata, full: result }),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [beyond, readFile, full, file, metadata]);

  const shown = full ?? metadata;
  const items = useMemo(
    () => [{ id: file.path, type: 'diff' as const, fileDiff: shown }],
    [file.path, shown],
  );
  const focused = range !== undefined;
  const options = useMemo(() => {
    const loadDiffFiles =
      readFile === undefined ? undefined : () => loadedFiles(file, metadata, readFile);
    return {
      ...BASE_OPTIONS,
      ...(focused && { unsafeCSS: FOCUS_CSS }),
      ...(loadDiffFiles !== undefined && { loadDiffFiles }),
    };
  }, [focused, readFile, file, metadata]);

  // How far this view has opened each gap for focuses, so the same focus again opens no more.
  const opened = useRef(new Map<string, number>());
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new diff starts with every gap closed.
  useEffect(() => opened.current.clear(), [items]);
  useCentredRange(
    view,
    section,
    file.path,
    beyond && full === undefined ? undefined : range,
    items,
    () => {
      if (!beyond || full === undefined || focus === undefined) return true;
      const rendered = view.current
        ?.getInstance()
        ?.getRenderedItems()
        .find((item) => item.id === file.path);
      if (rendered?.type !== 'diff') return false;
      const total = focus.side === 'old' ? full.deletionLines.length : full.additionLines.length;
      for (const { hunk, direction, lines } of expansionsFor(
        file.hunks,
        focus.side,
        focus.lines,
        total,
      )) {
        const key = `${hunk}:${direction}`;
        const more = lines - (opened.current.get(key) ?? 0);
        if (more <= 0) continue;
        rendered.instance.expandHunk(hunk, direction, more);
        opened.current.set(key, lines);
      }
      return true;
    },
  );

  return (
    <section className="file" aria-label={file.path} ref={section}>
      <div className="file-head">
        {label !== undefined && <span className="aside-tag">{label}</span>}
        <StatusTag status={file.status} />
        <span className="path">{file.path}</span>
        {file.oldPath !== undefined && <span className="from">{t.from(file.oldPath)}</span>}
        {note !== undefined && <span className="note">{note}</span>}
        {range !== undefined && (
          <span className="lines">{t.lines(range.start, range.end, focus?.side === 'old')}</span>
        )}
      </div>
      {file.binary || file.hunks.length === 0 ? (
        <p className="empty">{file.binary ? t.binary : t.noLineChanges}</p>
      ) : (
        <CodeView
          ref={view}
          className="code"
          items={items}
          selectedLines={range === undefined ? null : { id: file.path, range }}
          disableWorkerPool
          options={options}
        />
      )}
    </section>
  );
}

type RepoFileProps = {
  path: string;
  readFile: ReadFile;
  focus?: ViewerFocus | undefined;
  note?: string | undefined;
  label?: string | undefined;
};

/** A file of the repository the diff does not touch, as it is on the new side. */
export function RepoFileView({ path, readFile, focus, note, label }: RepoFileProps) {
  const t = useTexts();
  const view = useRef<Handle>(null);
  const section = useRef<HTMLElement>(null);
  const range = useRange(focus);
  const [read, setRead] = useState<{ text: string } | { error: string }>();
  useEffect(() => {
    let live = true;
    readFile(path, 'new').then(
      (text) => live && setRead({ text }),
      (error: unknown) => live && setRead({ error: String((error as Error).message ?? error) }),
    );
    return () => {
      live = false;
    };
  }, [path, readFile]);
  const items = useMemo(
    () =>
      read !== undefined && 'text' in read
        ? [
            // Without the newline that ends the last line, which would show as one more, empty.
            {
              id: path,
              type: 'file' as const,
              file: { name: path, contents: read.text.replace(/\n$/, '') },
            },
          ]
        : [],
    [path, read],
  );
  const options = useMemo(
    () => (range === undefined ? BASE_OPTIONS : { ...BASE_OPTIONS, unsafeCSS: FOCUS_CSS }),
    [range],
  );
  useCentredRange(view, section, path, items.length === 0 ? undefined : range, items);

  return (
    <section className="file" aria-label={path} ref={section}>
      <div className="file-head">
        {label !== undefined && <span className="aside-tag">{label}</span>}
        <span className="tag">{t.notChanged}</span>
        <span className="path">{path}</span>
        {note !== undefined && <span className="note">{note}</span>}
        {range !== undefined && (
          <span className="lines">{t.lines(range.start, range.end, false)}</span>
        )}
      </div>
      {read !== undefined && 'error' in read ? (
        <p className="empty">{read.error}</p>
      ) : (
        <CodeView
          ref={view}
          className="code"
          items={items}
          selectedLines={range === undefined ? null : { id: path, range }}
          disableWorkerPool
          options={options}
        />
      )}
    </section>
  );
}

/**
 * The range of a focus as the library selects it. A new range for every focus message, even one
 * equal to the last: each focus the agent sends (or the daemon repeats on reconnect) has to
 * bring its lines back into view.
 */
function useRange(focus: ViewerFocus | undefined): SelectedLineRange | undefined {
  return useMemo(
    () =>
      focus === undefined
        ? undefined
        : {
            start: focus.lines[0],
            end: focus.lines[1],
            side: focus.side === 'old' ? 'deletions' : 'additions',
          },
    [focus],
  );
}

/** Frames to wait for the view to show an item before giving up on scrolling to it. */
const MAX_FRAMES = 60;

/**
 * Centres `range` in the view whenever it changes or the items are redrawn (a reconnect reloads
 * the diff), and again when the view changes height (the person expands the history and it covers
 * part of it). `prepare` runs first, every frame until it returns true: it opens up the lines the
 * range needs once the item is on screen.
 */
function useCentredRange(
  view: RefObject<Handle | null>,
  section: RefObject<HTMLElement | null>,
  id: string,
  range: SelectedLineRange | undefined,
  items: unknown,
  prepare: () => boolean = () => true,
): void {
  const prepareRef = useRef(prepare);
  prepareRef.current = prepare;

  // biome-ignore lint/correctness/useExhaustiveDependencies: items is a trigger, not an input.
  useEffect(() => {
    if (range === undefined) return;
    let frames = 0;
    const scroll = () =>
      view.current?.scrollTo({ type: 'range', id, range, align: 'center', behavior: 'smooth' });
    // Let the view lay out the new selection (and any lines opened up) before measuring.
    const step = () => {
      if (prepareRef.current()) frame = requestAnimationFrame(scroll);
      else if (++frames < MAX_FRAMES) frame = requestAnimationFrame(step);
    };
    let frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [id, range, items]);

  useEffect(() => {
    const element = section.current;
    if (range === undefined || element === null) return;
    let height: number | undefined;
    const observer = new ResizeObserver(([entry]) => {
      const next = entry?.contentRect.height;
      if (next === undefined) return;
      if (height !== undefined && Math.abs(next - height) > 1) {
        view.current?.scrollTo({ type: 'range', id, range, align: 'center' });
      }
      height = next;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [view, section, id, range]);
}

/** Each file's diff with its whole files behind it, read once. */
const completions = new WeakMap<FileDiffMetadata, Promise<FileDiffMetadata>>();

/** Both sides of a file of the diff, read whole; null for a side it does not have. */
async function readSides(file: DiffFile, readFile: ReadFile): Promise<FileSides> {
  const [old, now] = await Promise.all([
    file.status === 'added' ? null : readFile(file.oldPath ?? file.path, 'old'),
    file.status === 'deleted' ? null : readFile(file.path, 'new'),
  ]);
  return { old, new: now };
}

function completeFile(
  file: DiffFile,
  metadata: FileDiffMetadata,
  readFile: ReadFile,
): Promise<FileDiffMetadata> {
  let completion = completions.get(metadata);
  if (completion === undefined) {
    completion = readSides(file, readFile).then((sides) => completeDiff(metadata, sides));
    completion.catch(() => completions.delete(metadata));
    completions.set(metadata, completion);
  }
  return completion;
}

/**
 * What the library asks for when the person opens up a gap: both whole files, once they are
 * known to match the patch (a working tree edited since would show other lines).
 */
async function loadedFiles(
  file: DiffFile,
  metadata: FileDiffMetadata,
  readFile: ReadFile,
): Promise<FileDiffLoadedFiles> {
  const sides = await readSides(file, readFile);
  completeDiff(metadata, sides);
  if (sides.new === null) throw new Error(`${file.path} has no new side.`);
  const newFile = { name: file.path, contents: sides.new };
  if (sides.old === null) throw new Error(`${file.path} has no old side.`);
  return { oldFile: { name: file.oldPath ?? file.path, contents: sides.old }, newFile };
}
