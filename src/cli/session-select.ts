import { prwalkHome } from '../server/state.js';
import type { ListReply, WalkthroughLink, WalkthroughSummary } from '../shared/protocol.js';
import { describeSource } from '../shared/session.js';
import { callDaemon, type Daemon, findDaemon, unexpectedReply } from './daemon-client.js';
import { UserError } from './errors.js';

export const NO_SESSION = 'No walkthrough is open. Run prwalk open first.';
const REPEAT = 'Repeat the command with --session <id>, the id your prwalk open printed';

/** `--session <id>`, which every command about one walkthrough takes. */
export type SessionOption = { session?: string };

/**
 * Which walkthrough a command is for: `--session`, else `PRWALK_SESSION`, else the only one
 * open. Never a guess: with several open and none named, or one named that is not open, it
 * throws listing the open ones.
 */
export function resolveSession({
  option,
  env,
  open,
}: {
  option?: string | undefined;
  env?: string | undefined;
  open: WalkthroughLink[];
}): string {
  if (open.length === 0) throw new UserError(NO_SESSION);
  const named = option ?? (env === '' ? undefined : env);
  if (named === undefined) {
    const [only] = open;
    if (open.length === 1 && only !== undefined) return only.id;
    throw new UserError(
      `${open.length} walkthroughs are open: say which one. ${REPEAT}:\n${listLines(open)}`,
    );
  }
  if (open.some(({ id }) => id === named)) return named;
  throw new UserError(
    `There is no walkthrough ${JSON.stringify(named)}. ${REPEAT}. Open walkthroughs:\n${listLines(open)}`,
  );
}

/** `  pr-482  PR #482 "Title"`, one line per walkthrough. */
export function listLines(open: WalkthroughLink[]): string {
  return open.map(({ id, meta }) => `  ${id}  ${describeSource(meta)}`).join('\n');
}

/** The walkthroughs open in a running daemon, in the order they were opened. */
export async function listWalkthroughs(daemon: Daemon): Promise<WalkthroughSummary[]> {
  const reply = await callDaemon(daemon, 'GET', '/api/w');
  if (reply.status !== 200) throw unexpectedReply(reply);
  return (reply.body as ListReply).walkthroughs;
}

/** A walkthrough a command acts on: its id, the root of its API and the page that shows it. */
export type Selected = { daemon: Daemon; id: string; api: string; url: string };

export function select(daemon: Daemon, id: string): Selected {
  return { daemon, id, api: `/api/w/${id}`, url: viewerUrl(daemon, id) };
}

export function viewerUrl(daemon: Daemon, id: string): string {
  return `${daemon.url}w/${id}`;
}

/** The running daemon and the walkthrough the command is for (see resolveSession). */
export async function selectWalkthrough(options: SessionOption): Promise<Selected> {
  const daemon = await findDaemon(prwalkHome());
  if (daemon === undefined) throw new UserError(NO_SESSION);
  const id = resolveSession({
    option: options.session,
    env: process.env.PRWALK_SESSION,
    open: await listWalkthroughs(daemon),
  });
  return select(daemon, id);
}
