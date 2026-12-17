import type { FileDiffMetadata } from '@pierre/diffs';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type DiffFile, parseDiff } from '../../src/shared/diff.js';
import type { AsideReport, Cause } from '../../src/shared/events.js';
import type { PlaybackState } from '../../src/shared/playback.js';
import type {
  ListReply,
  ServerMessage,
  ViewerFocus,
  ViewerMessage,
  ViewerUpdate,
  ViewerVoice,
  WalkthroughLink,
} from '../../src/shared/protocol.js';
import type { Script } from '../../src/shared/script.js';
import type { SessionMeta, SessionReply } from '../../src/shared/session.js';

/** Reads a whole file of the walkthrough on one side, once: later calls get the same text. */
export type ReadFile = (path: string, side: 'new' | 'old') => Promise<string>;

export type LoadedSession = {
  meta: SessionMeta;
  files: { file: DiffFile; metadata: FileDiffMetadata }[];
  /** Only when the daemon can read whole files (not for a patch file). */
  readFile?: ReadFile;
};

/** 'closed': the walkthrough is not open (any more); 'list': the page of the list, no walkthrough. */
export type SessionState =
  | { status: 'loading' }
  | { status: 'list' }
  | { status: 'closed' }
  | { status: 'error'; message: string }
  | { status: 'ready'; session: LoadedSession };

/** The walkthrough a page shows, from its address `/w/<id>`; undefined on the list (`/`). */
export function walkthroughOf(pathname: string): string | undefined {
  const match = /^\/w\/([^/]+)\/?$/.exec(pathname);
  if (match?.[1] === undefined) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/** A script to play and where to start it; `id` changes with every `script` message. */
export type LoadedScript = { id: number; script: Script; position: PlaybackState };

let scriptMessages = 0;

/** What the agent sends while a walkthrough is live: orders, answers and replaced steps. */
export type LiveMessage = Extract<ServerMessage, { type: 'command' | 'say' | 'replace' }>;

/** What the viewer reports: the script's position, the answer being said, and who caused it. */
export type PositionReport = { state: PlaybackState; aside: AsideReport | null; cause: Cause };

/**
 * 'open' once connected; 'reconnecting' while waiting to try again after a drop; 'superseded'
 * when another tab took over the walkthrough (this one no longer connects).
 */
export type ConnectionState = 'connecting' | 'open' | 'reconnecting' | 'superseded';

const FIRST_RETRY_MS = 500;
const MAX_RETRY_MS = 10_000;

/**
 * Keeps the viewer in step with the daemon: the walkthrough's session (fetched again on every
 * connection and every `session` message), the focus and the script pushed over the WebSocket,
 * and the list of walkthroughs open. Reconnects with a growing wait when the connection drops,
 * and reports the playback position back. Without `id`, only the list.
 */
export function useDaemon(id: string | undefined): {
  connection: ConnectionState;
  session: SessionState;
  focus: ViewerFocus | null;
  script: LoadedScript | null;
  /** The voice the daemon says to speak with. */
  voice: ViewerVoice;
  /** A newer prwalk the daemon has found, or null. */
  update: ViewerUpdate | null;
  /** The walkthroughs open, this one included; null until known. */
  walkthroughs: WalkthroughLink[] | null;
  reportPosition: (report: PositionReport) => void;
  /** Listens to the agent's live messages; returns how to stop listening. */
  subscribe: (listener: (message: LiveMessage) => void) => () => void;
} {
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const [session, setSession] = useState<SessionState>({ status: 'loading' });
  const [focus, setFocus] = useState<ViewerFocus | null>(null);
  const [script, setScript] = useState<LoadedScript | null>(null);
  const [voice, setVoice] = useState<ViewerVoice>(BROWSER_VOICE);
  const [update, setUpdate] = useState<ViewerUpdate | null>(null);
  const [walkthroughs, setWalkthroughs] = useState<WalkthroughLink[] | null>(null);
  const socketRef = useRef<WebSocket | undefined>(undefined);
  const listeners = useRef(new Set<(message: LiveMessage) => void>());

  useEffect(() => {
    let socket: WebSocket | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let latestLoad = 0;
    let stopped = false;
    /** The daemon said this page's walkthrough is not open: this connection is only for the list. */
    let closed = false;

    const load = async () => {
      const load = ++latestLoad;
      const list = fetchList().catch(() => null);
      const next = await (id === undefined
        ? Promise.resolve<SessionState>({ status: 'list' })
        : fetchSession(id)
      ).catch(
        (error: unknown): SessionState => ({
          status: 'error',
          message: error instanceof Error ? error.message : String(error),
        }),
      );
      if (load !== latestLoad || stopped) return;
      setSession(next);
      const open = await list;
      if (load === latestLoad && !stopped && open !== null) setWalkthroughs(open);
    };

    /**
     * Keeps the list and, if this page's walkthrough is closed but is in it (opened again, with
     * the same id), connects again to get it.
     */
    const listed = (open: WalkthroughLink[]) => {
      setWalkthroughs(open);
      if (!closed || !open.some((walkthrough) => walkthrough.id === id)) return;
      closed = false;
      const old = socket;
      connect();
      old?.close();
    };

    const connect = () => {
      const path = id === undefined ? '/ws' : `/ws/${encodeURIComponent(id)}`;
      const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path}`;
      const current = new WebSocket(url);
      socket = current;
      socketRef.current = current;
      current.onopen = () => {
        attempt = 0;
        setConnection('open');
        // The daemon only says which voice to use when it is not the browser's.
        setVoice(BROWSER_VOICE);
        void load();
      };
      current.onmessage = (event) => {
        const message = JSON.parse(String(event.data)) as ServerMessage;
        if (message.type === 'session') {
          setFocus(null);
          setScript(null);
          void load();
        } else if (message.type === 'closed') {
          // The connection stays, to keep the list up to date; nothing more comes for this one.
          latestLoad++;
          closed = true;
          setFocus(null);
          setScript(null);
          setSession({ status: 'closed' });
          fetchList().then(
            (open) => {
              if (!stopped && socket === current) listed(open);
            },
            () => {},
          );
        } else if (message.type === 'walkthroughs') {
          if (socket === current) listed(message.walkthroughs);
        } else if (message.type === 'focus') {
          setFocus(message.focus);
        } else if (message.type === 'script') {
          setFocus(null);
          setScript(
            message.script === null
              ? null
              : {
                  id: ++scriptMessages,
                  script: message.script,
                  position: resumeAt(message.position),
                },
          );
        } else if (
          message.type === 'command' ||
          message.type === 'say' ||
          message.type === 'replace'
        ) {
          for (const listener of listeners.current) listener(message);
        } else if (message.type === 'voice') {
          setVoice(message.voice);
        } else if (message.type === 'update') {
          setUpdate(message.update);
        } else if (message.type === 'superseded') {
          // The script stays, only so the notice speaks its language.
          stopped = true;
          setConnection('superseded');
          current.close();
        }
      };
      current.onclose = () => {
        if (stopped || socket !== current) return;
        setConnection('reconnecting');
        timer = setTimeout(connect, Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** attempt++));
      };
    };

    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      socket?.close();
    };
  }, [id]);

  const reportPosition = useCallback(({ state, aside, cause }: PositionReport) => {
    const socket = socketRef.current;
    if (socket?.readyState !== WebSocket.OPEN) return;
    socket.send(
      JSON.stringify({ type: 'position', ...state, aside, cause } satisfies ViewerMessage),
    );
  }, []);

  const subscribe = useCallback((listener: (message: LiveMessage) => void) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  return {
    connection,
    session,
    focus,
    script,
    voice,
    update,
    walkthroughs,
    reportPosition,
    subscribe,
  };
}

const BROWSER_VOICE: ViewerVoice = { kind: 'browser' };

/** Where to pick a script up: its last known position (the daemon pauses it for a new viewer). */
function resumeAt(position: PlaybackState | null): PlaybackState {
  return position ?? { status: 'idle', step: 0, sentence: 0 };
}

async function fetchList(): Promise<WalkthroughLink[]> {
  const reply = await fetch('/api/w');
  if (!reply.ok) throw new Error(`The daemon answered ${reply.status} for the walkthroughs.`);
  return ((await reply.json()) as ListReply).walkthroughs.map(({ id, meta }) => ({ id, meta }));
}

async function fetchSession(id: string): Promise<SessionState> {
  const api = `/api/w/${encodeURIComponent(id)}`;
  const reply = await fetch(`${api}/session`);
  if (reply.status === 404) return { status: 'closed' };
  if (!reply.ok) throw new Error(`The daemon answered ${reply.status} for the session.`);
  const view = (await reply.json()) as SessionReply;
  const diff = await fetch(`${api}/diff`);
  if (diff.status === 404) return { status: 'closed' };
  if (!diff.ok) throw new Error(`The daemon answered ${diff.status} for the diff.`);
  const session: LoadedSession = { meta: view.meta, files: parseDiff(await diff.text()) };
  if (view.contents === true) session.readFile = fileReader(api);
  return { status: 'ready', session };
}

/** Reads whole files from the daemon, each side of each file once for this session. */
function fileReader(api: string): ReadFile {
  const read = new Map<string, Promise<string>>();
  return (path, side) => {
    const key = `${side}:${path}`;
    let text = read.get(key);
    if (text === undefined) {
      text = fetch(`${api}/file?${new URLSearchParams({ path, side })}`).then(async (reply) => {
        if (reply.ok) return reply.text();
        const body = (await reply.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `The daemon answered ${reply.status} for ${path}.`);
      });
      text.catch(() => read.delete(key));
      read.set(key, text);
    }
    return text;
  };
}
