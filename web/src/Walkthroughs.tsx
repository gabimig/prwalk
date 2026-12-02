import type { WalkthroughLink } from '../../src/shared/protocol.js';
import { useTexts } from './i18n.js';

const href = (id: string) => `/w/${encodeURIComponent(id)}${location.search}`;

/**
 * The page of the walkthroughs open, with a link to each: at `/` when there is not exactly one,
 * and in place of a walkthrough that is not open (`closed`, its id).
 */
export function WalkthroughList({
  walkthroughs,
  closed,
}: {
  walkthroughs: WalkthroughLink[] | null;
  closed?: string;
}) {
  const t = useTexts();
  return (
    <main className="walkthroughs">
      <div className="walkthroughs-box">
        {closed !== undefined && (
          <div className="walkthroughs-closed" role="alert">
            <h1>{t.closedTitle(closed)}</h1>
            <p>{t.closedText}</p>
          </div>
        )}
        {walkthroughs === null ? (
          <p className="notice">{t.connecting}</p>
        ) : walkthroughs.length === 0 ? (
          <p className="notice">
            {t.noSession} <code>prwalk open</code>.
          </p>
        ) : (
          <>
            <h2>{t.listTitle}</h2>
            <ul>
              {walkthroughs.map(({ id, meta }) => (
                <li key={id}>
                  <a href={href(id)}>
                    <span className="walkthrough-title">{meta.title}</span>
                    <span className="walkthrough-source">{t.source(meta)}</span>
                  </a>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </main>
  );
}

/** In the header, only with more than one open: the others, as plain links to their pages. */
export function OtherWalkthroughs({
  walkthroughs,
  current,
}: {
  walkthroughs: WalkthroughLink[] | null;
  current: string;
}) {
  const t = useTexts();
  const others = walkthroughs?.filter(({ id }) => id !== current) ?? [];
  if (others.length === 0) return null;
  return (
    <details className="others">
      <summary>{t.others(others.length)}</summary>
      <ul aria-label={t.othersLabel}>
        {others.map(({ id, meta }) => (
          <li key={id}>
            <a href={href(id)}>
              <span className="walkthrough-title">{meta.title}</span>
              <span className="walkthrough-source">{t.source(meta)}</span>
            </a>
          </li>
        ))}
      </ul>
    </details>
  );
}
