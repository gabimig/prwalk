import { useEffect, useLayoutEffect, useRef } from 'react';

/** How close to the edges of the window a card may come. */
const MARGIN = 8;

/**
 * A small card that says what an icon-only button does, shown while the pointer rests on the
 * button (after a short delay, and only with a real pointer: not on a tap) or at once while it has
 * keyboard focus. Put it inside the button; the stylesheet does the showing (`.hover-card`).
 *
 * It is hidden from screen readers: the button's own accessible name already says the same. It
 * never takes clicks, moves sideways to stay inside the window, and hides on Escape or a click
 * until the pointer comes back or the keyboard focuses the button again.
 */
export function HoverCard({ text, side = 'above' }: { text: string; side?: 'above' | 'below' }) {
  const card = useRef<HTMLSpanElement>(null);

  // Keep it inside the window: measured centred on the button, then moved by what sticks out.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new text changes the card's width.
  useLayoutEffect(() => {
    place(card.current);
  }, [text]);

  useEffect(() => {
    const element = card.current;
    const owner = element?.parentElement;
    if (element == null || owner == null) return;
    const show = () => {
      owner.removeAttribute('data-card-hidden');
      place(element);
    };
    const hide = () => owner.setAttribute('data-card-hidden', '');
    // A click focuses the button too: only keyboard focus brings back a card a click hid.
    const onFocus = () => {
      if (owner.matches(':focus-visible')) show();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') hide();
    };
    owner.addEventListener('pointerenter', show);
    owner.addEventListener('focus', onFocus);
    owner.addEventListener('pointerleave', show);
    owner.addEventListener('pointerdown', hide);
    document.addEventListener('keydown', onKey);
    return () => {
      owner.removeEventListener('pointerenter', show);
      owner.removeEventListener('focus', onFocus);
      owner.removeEventListener('pointerleave', show);
      owner.removeEventListener('pointerdown', hide);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  return (
    <span ref={card} className="hover-card" data-side={side} aria-hidden="true">
      {text}
    </span>
  );
}

function place(card: HTMLElement | null): void {
  if (card === null) return;
  card.style.setProperty('--card-shift', '0px');
  const { left, right } = card.getBoundingClientRect();
  const width = document.documentElement.clientWidth;
  const shift = left < MARGIN ? MARGIN - left : right > width - MARGIN ? width - MARGIN - right : 0;
  card.style.setProperty('--card-shift', `${shift}px`);
}
