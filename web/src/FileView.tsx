import type { FileDiffMetadata, SelectedLineRange } from '@pierre/diffs';
import { CodeView, type CodeViewHandle } from '@pierre/diffs/react';
import { useEffect, useMemo, useRef } from 'react';
import type { DiffFile } from '../../src/shared/diff.js';
import type { ViewerFocus } from '../../src/shared/protocol.js';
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

type Props = {
  file: DiffFile;
  metadata: FileDiffMetadata;
  focus?: ViewerFocus | undefined;
  /** A short label next to the file name: why this file is being shown. */
  note?: string | undefined;
  /** A tag saying this is not a step of the script, like "Answer". */
  label?: string | undefined;
};

/** One file of the diff with its header; with a focus, its range highlighted and centred. */
export function FileView({ file, metadata, focus, note, label }: Props) {
  const t = useTexts();
  const view = useRef<CodeViewHandle<undefined, undefined>>(null);
  const section = useRef<HTMLElement>(null);
  const items = useMemo(
    () => [{ id: file.path, type: 'diff' as const, fileDiff: metadata }],
    [file.path, metadata],
  );
  // A new range for every focus message, even one equal to the last: each focus the agent
  // sends (or the daemon repeats on reconnect) has to bring its lines back into view.
  const range = useMemo<SelectedLineRange | undefined>(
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
  const focused = range !== undefined;
  const options = useMemo(
    () => (focused ? { ...BASE_OPTIONS, unsafeCSS: FOCUS_CSS } : BASE_OPTIONS),
    [focused],
  );

  // Also scroll again when the items change: a reconnect reloads the diff and redraws the file.
  // biome-ignore lint/correctness/useExhaustiveDependencies: items is a trigger, not an input.
  useEffect(() => {
    if (range === undefined) return;
    // Let the view lay out the new selection before measuring where to scroll.
    const frame = requestAnimationFrame(() =>
      view.current?.scrollTo({
        type: 'range',
        id: file.path,
        range,
        align: 'center',
        behavior: 'smooth',
      }),
    );
    return () => cancelAnimationFrame(frame);
  }, [file.path, range, items]);

  // When the view changes height (the person expands the history and it covers part of it),
  // centre the range again so it stays in sight.
  useEffect(() => {
    const element = section.current;
    if (range === undefined || element === null) return;
    let height: number | undefined;
    const observer = new ResizeObserver(([entry]) => {
      const next = entry?.contentRect.height;
      if (next === undefined) return;
      if (height !== undefined && Math.abs(next - height) > 1) {
        view.current?.scrollTo({ type: 'range', id: file.path, range, align: 'center' });
      }
      height = next;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [file.path, range]);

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
