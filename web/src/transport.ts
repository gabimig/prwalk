import type { PlaybackAction } from '../../src/shared/playback.js';
import type { Texts } from './i18n.js';

export type TransportButton = {
  type: PlaybackAction['type'];
  /** The button's accessible name. */
  label: string;
  /** The key that does the same, as aria-keyshortcuts names it. */
  shortcut?: string;
  /** The text of its hover card: what it does and its key. */
  card: string;
};

/**
 * The buttons of the bottom bar, in order, with what their cards say. The play/pause button says
 * what a click does now: pause while playing, play otherwise. (Before the start, the page's Start
 * card covers the bar.)
 */
export function transportButtons(t: Texts, playing: boolean): TransportButton[] {
  const button = (
    type: PlaybackAction['type'],
    label: string,
    key?: { shown: string; shortcut: string },
  ): TransportButton => ({
    type,
    label,
    ...(key === undefined ? {} : { shortcut: key.shortcut }),
    card: key === undefined ? label : `${label} · ${key.shown}`,
  });
  return [
    button('restartAll', t.restartAll),
    button('prev', t.previous, { shown: '←', shortcut: 'ArrowLeft' }),
    button('restartStep', t.restartStep, { shown: 'R', shortcut: 'R' }),
    button('toggle', playing ? t.pause : t.play, { shown: t.space, shortcut: 'Space' }),
    button('next', t.next, { shown: '→', shortcut: 'ArrowRight' }),
  ];
}
