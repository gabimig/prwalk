import type { IncomingMessage, ServerResponse } from 'node:http';
import type { WebSocket } from 'ws';
import { checkScriptAgainstDiff } from '../shared/check-script.js';
import { checkFocus, type FileLengths } from '../shared/diff.js';
import {
  type AsideReport,
  deriveEvents,
  type PlaybackEvent,
  wakesAgent,
} from '../shared/events.js';
import { initialPlayback, type PlaybackState } from '../shared/playback.js';
import {
  type CommandReply,
  commandRequestSchema,
  type EventsReply,
  type FocusReply,
  focusRequestSchema,
  type ReplaceReply,
  replaceRequestSchema,
  type SayReply,
  type ScriptReply,
  type ServerMessage,
  sayRequestSchema,
  type TransportCommand,
  type ViewerFocus,
  viewerMessageSchema,
  type WaitReply,
  type WalkthroughLink,
  type WalkthroughSummary,
} from '../shared/protocol.js';
import { listSteps, positionAfterReplace, replaceSteps, resolveStep } from '../shared/replace.js';
import { type Script, validateScript } from '../shared/script.js';
import type { Contents, SessionReply, SessionView } from '../shared/session.js';
import {
  ContentError,
  type ContentReader,
  lineCount,
  type ReaderOptions,
  type Side,
} from './contents.js';
import { messageOf, readBody, send, sendJson } from './http.js';

/** The viewer only sends small position reports; anything larger is a misbehaving client. */
export const MAX_VIEWER_MESSAGE_BYTES = 64 * 1024;
const SCRIPT_PLAYING =
  'A script is playing. Run prwalk play --clear to unload it before using prwalk focus.';
const NO_SCRIPT = 'No script is loaded. Load one with prwalk play <file>.';
/** How many events a walkthrough keeps; older ones are dropped, seen or not. */
const MAX_EVENTS = 200;
/** The longest `GET /api/w/<id>/wait` may hold a request; the CLI asks for less and asks again. */
const MAX_WAIT_MS = 10 * 60 * 1000;

/** A patch has no files to read beyond its lines. */
export const PATCH_ONLY =
  'This walkthrough was opened from a patch file: only the lines of the diff can be shown.';
const NO_CONTENTS =
  'This walkthrough has nowhere to read whole files from: only the lines of the diff can be shown. Open it again with prwalk open.';

export type Session = SessionView & { patch: string; contents?: Contents | undefined };

/** The loaded script and the last position (and answer) the active viewer reported for it. */
type Playback = { script: Script; position: PlaybackState; aside: AsideReport | null };

/** What a walkthrough needs from the daemon around it. */
export type WalkthroughContext = {
  maxBodyBytes: number;
  /** How long an order waits for the viewer to report its position. */
  answerTimeoutMs: number;
  /** The page that shows a walkthrough, for the messages that ask to open it. */
  viewerUrl: (id: string) => string;
  /** A number that grows with every call: when the walkthrough was last used. */
  tick: () => number;
  /** Makes the reader of a walkthrough's whole files. */
  readContents: (contents: Contents, options: ReaderOptions) => ContentReader;
};

/**
 * One walkthrough of the daemon: its session (where the diff came from, the diff and its index),
 * the focus, the script and the last position reported, its viewers, and its log of events with
 * what the agent has been handed of it.
 *
 * The last viewer to connect is the active one (when it closes, the most recent one still open
 * takes over): only its position counts, and while a script is loaded the others are told they
 * have been superseded.
 */
export class Walkthrough {
  focus: ViewerFocus | null = null;
  playback: Playback | undefined;
  /** When it was last used, by a request or a viewer, from the context's tick. */
  lastUsed: number;
  readonly viewers = new Set<WebSocket>();
  private active: WebSocket | undefined;
  private events: PlaybackEvent[] = [];
  private lastSeq = 0;
  private seenSeq = 0;
  /** `GET wait` requests on hold, woken on every new event. */
  private readonly waiters = new Set<(closing?: boolean) => void>();
  /** Orders waiting for the next position report. */
  private readonly answerWaiters = new Set<(position: PlaybackState) => void>();
  /** Reads whole files when a range goes beyond the diff; none for a patch file. */
  private reader: ContentReader | undefined;

  constructor(
    readonly id: string,
    readonly key: string,
    public session: Session,
    private readonly context: WalkthroughContext,
  ) {
    this.lastUsed = context.tick();
    this.reader = this.makeReader();
  }

  private makeReader(): ContentReader | undefined {
    const { contents, index } = this.session;
    if (contents === undefined) return undefined;
    const inDiff = (path: string) =>
      index.files.some((file) => file.path === path || file.oldPath === path);
    return this.context.readContents(contents, { inDiff });
  }

  /**
   * Runs a check of ranges against the diff with the files it needs read: a first pass finds
   * which files (if any: a range inside a hunk needs none), the second has their lengths.
   */
  private async withFiles<T>(check: (lengths?: FileLengths) => T): Promise<T> {
    const { reader } = this;
    if (reader === undefined) {
      return this.session.meta.kind === 'patch' ? check(() => PATCH_ONLY) : check();
    }
    const wanted = new Map<string, [string, Side]>();
    const first = check((path, side) => {
      wanted.set(`${side}:${path}`, [path, side]);
      return undefined;
    });
    if (wanted.size === 0) return first;
    const known = new Map<string, number | string>();
    await Promise.all(
      [...wanted].map(async ([key, [path, side]]) => {
        try {
          known.set(key, lineCount(await reader.read(path, side)));
        } catch (error) {
          known.set(key, messageOf(error));
        }
      }),
    );
    return check((path, side) => known.get(`${side}:${path}`));
  }

  get link(): WalkthroughLink {
    return { id: this.id, meta: this.session.meta };
  }

  summary(): WalkthroughSummary {
    return {
      ...this.link,
      viewers: this.viewerCount(),
      playback: this.playback?.position ?? null,
      steps: this.playback?.script.steps.length ?? null,
    };
  }

  touch(): void {
    this.lastUsed = this.context.tick();
  }

  viewerCount(): number {
    return [...this.viewers].filter((viewer) => viewer.readyState === viewer.OPEN).length;
  }

  /**
   * Opens the same origin again. With the same diff nothing changes; with another one its
   * content is replaced (no script, no focus, a new log of events) and its viewers load it
   * again. Says whether it was replaced.
   */
  reopen(next: Session): boolean {
    this.touch();
    if (next.patch === this.session.patch) return false;
    this.session = next;
    this.reader = this.makeReader();
    this.focus = null;
    this.playback = undefined;
    this.events = [];
    this.seenSeq = this.lastSeq;
    this.broadcast({ type: 'session' });
    return true;
  }

  /** A viewer connects: it becomes the active one and gets what there is to show. */
  attach(viewer: WebSocket): void {
    this.touch();
    this.viewers.add(viewer);
    viewer.on('message', (data) => this.onViewerMessage(viewer, String(data)));
    this.active = viewer;
    this.pausePlayback();
    sendTo(viewer, { type: 'focus', focus: this.focus });
    if (this.playback !== undefined) this.sendScript();
  }

  /** A viewer has gone: the most recent one still open takes over, so a tab left alone is never superseded. */
  detach(viewer: WebSocket): void {
    if (!this.viewers.delete(viewer) || this.active !== viewer) return;
    this.pausePlayback();
    this.active = [...this.viewers].findLast((other) => other.readyState === other.OPEN);
  }

  /** Tells its viewers it is closed, and lets go of them and of the requests waiting on it. */
  close(): void {
    this.broadcast({ type: 'closed' });
    this.viewers.clear();
    this.active = undefined;
    this.stop();
  }

  /** Answers the `wait` requests on hold, as the daemon shuts down or the walkthrough closes. */
  stop(): void {
    for (const wake of this.waiters) wake(true);
  }

  broadcast(message: ServerMessage): void {
    for (const viewer of this.viewers) sendTo(viewer, message);
  }

  /** `<method> <action>` of `/api/w/<id>/<action>`. */
  async handle(route: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    this.touch();
    const session = this.session;
    switch (route) {
      case 'GET session':
        return sendJson(res, 200, {
          meta: session.meta,
          index: session.index,
          viewers: this.viewerCount(),
          ...(this.reader !== undefined && { contents: true as const }),
          ...(this.playback !== undefined && {
            playback: this.playback.position,
            aside: this.playback.aside,
          }),
        } satisfies SessionReply);
      case 'GET diff':
        return send(res, 200, 'text/plain; charset=utf-8', session.patch);
      case 'GET file': {
        const params = new URL(req.url ?? '/', 'http://localhost').searchParams;
        const path = params.get('path');
        const side = params.get('side') ?? 'new';
        if (path === null || (side !== 'new' && side !== 'old')) {
          return sendJson(res, 400, { error: 'give a path, and a side that is new or old' });
        }
        if (this.reader === undefined) {
          const error = session.meta.kind === 'patch' ? PATCH_ONLY : NO_CONTENTS;
          return sendJson(res, 409, { error });
        }
        // The old side of a renamed file is under its old path.
        const renamed = session.index.files.find((file) => file.path === path)?.oldPath;
        try {
          const text = await this.reader.read(side === 'old' ? (renamed ?? path) : path, side);
          return send(res, 200, 'text/plain; charset=utf-8', text);
        } catch (error) {
          if (!(error instanceof ContentError)) throw error;
          return sendJson(res, error.status, { error: error.message });
        }
      }
      case 'GET script':
        if (this.playback === undefined) return sendJson(res, 404, { error: 'no script' });
        return sendJson(res, 200, this.playback.script);
      case 'PUT script': {
        const body = await readBody(req, this.context.maxBodyBytes);
        if (body === undefined) return sendJson(res, 413, { error: 'script is too large' });
        let input: unknown;
        try {
          input = JSON.parse(body);
        } catch (error) {
          return sendJson(res, 400, { error: `invalid script: ${messageOf(error)}` });
        }
        const result = validateScript(input);
        const errors = result.ok
          ? await this.withFiles((lengths) =>
              checkScriptAgainstDiff(result.script, session.index, lengths),
            )
          : result.errors;
        if (!result.ok || errors.length > 0) return sendJson(res, 422, { errors });
        this.playback = { script: result.script, position: initialPlayback, aside: null };
        this.focus = null;
        // The events were about the script before: a new one starts a new log, like a session.
        this.events = [];
        this.seenSeq = this.lastSeq;
        this.sendScript();
        return sendJson(res, 200, {
          steps: result.script.steps.length,
          viewers: this.viewerCount(),
        } satisfies ScriptReply);
      }
      case 'DELETE script':
        if (this.playback !== undefined) {
          this.playback = undefined;
          if (this.active !== undefined) sendTo(this.active, this.scriptMessage());
        }
        return sendJson(res, 200, { ok: true });
      case 'POST focus': {
        if (this.playback !== undefined) return sendJson(res, 409, { error: SCRIPT_PLAYING });
        const body = await readBody(req, MAX_VIEWER_MESSAGE_BYTES);
        if (body === undefined) return sendJson(res, 413, { error: 'focus is too large' });
        let requested: ReturnType<typeof focusRequestSchema.parse>['focus'];
        try {
          requested = focusRequestSchema.parse(JSON.parse(body === '' ? '{}' : body)).focus;
        } catch (error) {
          return sendJson(res, 400, { error: `invalid focus: ${messageOf(error)}` });
        }
        if (requested != null) {
          const problem = await this.withFiles((lengths) =>
            checkFocus(session.index, requested, lengths),
          );
          if (problem !== undefined) return sendJson(res, 422, { error: problem });
        }
        this.focus =
          requested == null
            ? null
            : { file: requested.file, side: requested.side ?? 'new', lines: requested.lines };
        this.broadcast({ type: 'focus', focus: this.focus });
        return sendJson(res, 200, {
          focus: this.focus,
          viewers: this.viewerCount(),
        } satisfies FocusReply);
      }
      case 'POST events': {
        const reply: EventsReply = { events: this.unseen() };
        this.seenSeq = this.lastSeq;
        return sendJson(res, 200, reply);
      }
      case 'GET wait': {
        const raw = new URL(req.url ?? '/', 'http://localhost').searchParams.get('timeout');
        const timeoutMs = Number(raw);
        if (raw === null || !Number.isInteger(timeoutMs) || timeoutMs < 0) {
          return sendJson(res, 400, { error: 'timeout must be a whole number of milliseconds' });
        }
        if (this.shouldWake()) return sendJson(res, 200, { woke: true } satisfies WaitReply);
        return this.holdWait(res, Math.min(timeoutMs, MAX_WAIT_MS));
      }
      case 'POST command': {
        const body = await readBody(req, MAX_VIEWER_MESSAGE_BYTES);
        if (body === undefined) return sendJson(res, 413, { error: 'order is too large' });
        let request: ReturnType<typeof commandRequestSchema.parse>;
        try {
          request = commandRequestSchema.parse(JSON.parse(body));
        } catch (error) {
          return sendJson(res, 400, { error: `invalid order: ${messageOf(error)}` });
        }
        if (this.playback === undefined) return sendJson(res, 409, { error: NO_SCRIPT });
        const viewer = this.activeViewer();
        if (viewer === undefined) return sendJson(res, 409, { error: this.noViewer() });
        let command: TransportCommand;
        if (request.type === 'goto') {
          const ref = request.step ?? '';
          const step = resolveStep(this.playback.script, ref);
          if (step === undefined) {
            return sendJson(res, 422, {
              error: `There is no step ${JSON.stringify(ref)}. Give a step id or number: ${listSteps(this.playback.script)}.`,
            });
          }
          command = { type: 'goto', step };
        } else {
          command = { type: request.type };
        }
        return sendJson(res, 200, await this.sendCommand(viewer, command));
      }
      case 'POST say': {
        const body = await readBody(req, this.context.maxBodyBytes);
        if (body === undefined) return sendJson(res, 413, { error: 'answer is too large' });
        let request: ReturnType<typeof sayRequestSchema.parse>;
        try {
          request = sayRequestSchema.parse(JSON.parse(body));
        } catch (error) {
          return sendJson(res, 400, { error: `invalid answer: ${messageOf(error)}` });
        }
        const { focus: asked } = request;
        if (asked !== undefined) {
          const problem = await this.withFiles((lengths) =>
            checkFocus(session.index, asked, lengths),
          );
          if (problem !== undefined) return sendJson(res, 422, { error: problem });
        }
        const viewer = this.activeViewer();
        if (viewer === undefined) return sendJson(res, 409, { error: this.noViewer() });
        const { text, question, focus: requested, resume } = request;
        sendTo(viewer, {
          type: 'say',
          answer: {
            text,
            ...(question !== undefined && { question }),
            ...(requested !== undefined && {
              focus: {
                file: requested.file,
                side: requested.side ?? 'new',
                lines: requested.lines,
              },
            }),
            resume: resume ?? false,
          },
        });
        return sendJson(res, 200, {
          ok: true,
          position: this.playback?.position ?? null,
        } satisfies SayReply);
      }
      case 'POST replace': {
        const playback = this.playback;
        if (playback === undefined) return sendJson(res, 409, { error: NO_SCRIPT });
        const body = await readBody(req, this.context.maxBodyBytes);
        if (body === undefined) return sendJson(res, 413, { error: 'steps are too large' });
        let request: ReturnType<typeof replaceRequestSchema.parse>;
        try {
          request = replaceRequestSchema.parse(JSON.parse(body));
        } catch (error) {
          return sendJson(res, 400, { error: `invalid replacement: ${messageOf(error)}` });
        }
        const from = resolveStep(playback.script, request.from);
        if (from === undefined) {
          return sendJson(res, 422, {
            errors: [
              `There is no step ${JSON.stringify(request.from)} to replace from. Give a step id or number: ${listSteps(playback.script)}.`,
            ],
          });
        }
        const result = await this.withFiles((lengths) =>
          replaceSteps(playback.script, from, request.steps, session.index, lengths),
        );
        if (!result.ok) return sendJson(res, 422, { errors: result.errors });
        playback.script = result.script;
        playback.position = positionAfterReplace(playback.position, from, result.script);
        const viewer = this.activeViewer();
        if (viewer !== undefined) sendTo(viewer, { type: 'replace', script: result.script, from });
        return sendJson(res, 200, {
          steps: result.script.steps.length,
          viewers: this.viewerCount(),
        } satisfies ReplaceReply);
      }
      default:
        return sendJson(res, 404, { error: `no route for ${route} of a walkthrough` });
    }
  }

  private activeViewer(): WebSocket | undefined {
    const active = this.active;
    return active?.readyState === active?.OPEN ? active : undefined;
  }

  private noViewer(): string {
    return `No viewer is open. Open ${this.context.viewerUrl(this.id)} in a browser.`;
  }

  private unseen(): PlaybackEvent[] {
    return this.events.filter((event) => event.seq > this.seenSeq);
  }

  private shouldWake(): boolean {
    return this.unseen().some(wakesAgent);
  }

  private scriptMessage(): ServerMessage {
    return {
      type: 'script',
      script: this.playback?.script ?? null,
      position: this.playback?.position ?? null,
    };
  }

  /** The active viewer changes: no one plays until the new one does, so a playing walkthrough pauses. */
  private pausePlayback(): void {
    const playback = this.playback;
    if (playback === undefined) return;
    playback.aside = null;
    if (playback.position.status === 'playing') {
      playback.position = { ...playback.position, status: 'paused' };
    }
  }

  /** The script goes to the active viewer; with one loaded, every other viewer stands down. */
  private sendScript(): void {
    for (const viewer of this.viewers) {
      if (viewer === this.active) sendTo(viewer, this.scriptMessage());
      else if (this.playback !== undefined) sendTo(viewer, { type: 'superseded' });
    }
  }

  /** A position report from the active viewer; anything else, or anything malformed, is ignored. */
  private onViewerMessage(viewer: WebSocket, data: string): void {
    const playback = this.playback;
    if (viewer !== this.active || playback === undefined) return;
    let message: ReturnType<typeof viewerMessageSchema.parse>;
    try {
      message = viewerMessageSchema.parse(JSON.parse(data));
    } catch {
      return;
    }
    const { script } = playback;
    const step = script.steps[message.step];
    if (step === undefined || message.sentence >= step.say.length) return;
    this.touch();
    const position = { status: message.status, step: message.step, sentence: message.sentence };
    const aside = message.aside ?? null;
    const derived = deriveEvents(
      { ...playback.position, aside: playback.aside },
      { ...position, aside },
      message.cause ?? 'auto',
    );
    playback.position = position;
    playback.aside = aside;
    for (const event of derived) {
      const id = script.steps[event.step]?.id ?? '';
      const fromId = event.from === undefined ? undefined : script.steps[event.from]?.id;
      this.events.push({
        ...event,
        seq: ++this.lastSeq,
        id,
        ...(fromId !== undefined && { fromId }),
      });
    }
    this.events = this.events.slice(-MAX_EVENTS);
    for (const answer of this.answerWaiters) answer(position);
    if (derived.length > 0) for (const wake of this.waiters) wake();
  }

  /** Sends an order to the active viewer and waits for the position it reports next. */
  private sendCommand(viewer: WebSocket, command: TransportCommand): Promise<CommandReply> {
    return new Promise((resolve) => {
      const finish = (answered: boolean, position: PlaybackState) => {
        clearTimeout(timer);
        this.answerWaiters.delete(onAnswer);
        resolve({ answered, position });
      };
      const onAnswer = (position: PlaybackState) => finish(true, position);
      const timer = setTimeout(
        () => finish(false, this.playback?.position ?? initialPlayback),
        this.context.answerTimeoutMs,
      );
      this.answerWaiters.add(onAnswer);
      sendTo(viewer, { type: 'command', command });
    });
  }

  /** Holds a `GET wait` until an event worth waking the agent for, or the timeout. */
  private holdWait(res: ServerResponse, timeoutMs: number): void {
    const forget = () => {
      clearTimeout(timer);
      this.waiters.delete(onEvent);
    };
    const reply = (woke: boolean) => {
      forget();
      if (!res.writableEnded) sendJson(res, 200, { woke } satisfies WaitReply);
    };
    const onEvent = (closing = false) => {
      if (closing || this.shouldWake()) reply(this.shouldWake());
    };
    const timer = setTimeout(() => reply(false), timeoutMs);
    this.waiters.add(onEvent);
    // The CLI went away (killed, or its own timeout): forget the request.
    res.on('close', forget);
  }
}

export function sendTo(viewer: WebSocket, message: ServerMessage): void {
  if (viewer.readyState === viewer.OPEN) viewer.send(JSON.stringify(message));
}
