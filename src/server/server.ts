import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { buildDiffIndex } from '../shared/diff.js';
import {
  type ListReply,
  type OpenReply,
  type ServerMessage,
  ttsRequestSchema,
  type ViewerUpdate,
  type ViewerVoice,
  type VoiceReply,
  type WalkthroughLink,
} from '../shared/protocol.js';
import {
  type Contents,
  describeSource,
  type SessionInput,
  sessionInputSchema,
  WALKTHROUGH_ID,
  walkthroughId,
} from '../shared/session.js';
import { loadAdapter, Synthesizer } from './adapter.js';
import { type ContentReader, createContentReader, type ReaderOptions } from './contents.js';
import { messageOf, readBody, send, sendJson } from './http.js';
import type { VoiceConfig } from './state.js';
import {
  MAX_VIEWER_MESSAGE_BYTES,
  type Session,
  sendTo,
  Walkthrough,
  type WalkthroughContext,
} from './walkthrough.js';

export const TOKEN_HEADER = 'x-prwalk-token';
const DEFAULT_MAX_BODY_BYTES = 50 * 1024 * 1024;
const DEFAULT_ANSWER_TIMEOUT_MS = 2000;
/** How many walkthroughs the daemon holds at once. */
export const MAX_WALKTHROUGHS = 8;
/** The compiled viewer, from both src/server (tests) and dist/server (the binary). */
const DEFAULT_WEB_ROOT = fileURLToPath(new URL('../../dist/web', import.meta.url));

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

export type ServerOptions = {
  /** 0 picks a free port; the chosen one is on the result. */
  port: number;
  /** Required on every request that changes something, in the `x-prwalk-token` header. */
  token: string;
  maxBodyBytes?: number;
  /** Called after `POST /api/stop` has been answered and the server has closed. */
  onStop?: () => void;
  /** Folder with the compiled viewer (default: dist/web). */
  webRoot?: string;
  /** How long an order waits for the viewer to report its position (default: 2 s). */
  answerTimeoutMs?: number;
  /**
   * Shut down after this long with no viewer connected and no request received (default: never).
   */
  idleMs?: number;
  /** Called once the server has closed for being idle. */
  onIdle?: () => void;
  /**
   * The voice in config.json, read again on `POST /api/voice` (default: none, the browser's).
   * The only way to choose an adapter: no request can name one.
   */
  voice?: () => VoiceConfig | undefined;
  /** Writes a line to the daemon's log (default: nowhere). */
  log?: (line: string) => void;
  /**
   * Whether a newer prwalk has been released, undefined when not or not known. Run when the
   * server starts and on every open, without anything waiting for it (default: never).
   */
  checkUpdate?: () => Promise<ViewerUpdate | undefined>;
  /** How many walkthroughs it holds at once (default: 8). */
  maxWalkthroughs?: number;
  /** Makes the reader of a walkthrough's whole files (default: gh and git, see contents.ts). */
  readContents?: (contents: Contents, options: ReaderOptions) => ContentReader;
};

export type RunningServer = { port: number; close(): Promise<void> };

/**
 * The daemon's HTTP API and the viewers' WebSocket. Listens on 127.0.0.1 only and stores and
 * serves; it only runs gh or git to read a walkthrough's whole files (see contents.ts).
 *
 * It holds up to `maxWalkthroughs` walkthroughs (see Walkthrough), each at `/w/<id>` with its
 * API under `/api/w/<id>/` and its WebSocket at `/ws/<id>`. The voice, the notice of a newer
 * version, the token and the idle shutdown are the daemon's, shared by all of them.
 */
export function startServer(options: ServerOptions): Promise<RunningServer> {
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const maxWalkthroughs = options.maxWalkthroughs ?? MAX_WALKTHROUGHS;
  const webRoot = resolve(options.webRoot ?? DEFAULT_WEB_ROOT);
  let port = options.port;
  /** The walkthroughs by id, in the order they were opened. */
  const walkthroughs = new Map<string, Walkthrough>();
  let clock = 0;
  const context: WalkthroughContext = {
    maxBodyBytes,
    answerTimeoutMs: options.answerTimeoutMs ?? DEFAULT_ANSWER_TIMEOUT_MS,
    viewerUrl: (id) => `http://127.0.0.1:${port}/w/${id}`,
    tick: () => ++clock,
    readContents: options.readContents ?? createContentReader,
  };
  const links = (): WalkthroughLink[] => [...walkthroughs.values()].map((w) => w.link);

  /** The adapter in use, if any, where it was loaded from, and its last failure. */
  let voice: { synthesizer?: Synthesizer; path?: string; failure: string | null } = {
    failure: null,
  };
  const log = options.log ?? (() => {});
  /** Lets the viewer ask for audio, and nothing else; it only ever goes to the viewer's page. */
  const viewerToken = randomBytes(32).toString('hex');
  const viewerVoice = (): ViewerVoice =>
    voice.synthesizer === undefined
      ? { kind: 'browser' }
      : { kind: 'remote', name: voice.synthesizer.adapter.name, token: viewerToken };
  const voiceReply = (): VoiceReply => ({
    provider:
      voice.synthesizer === undefined
        ? { kind: 'browser' }
        : { kind: 'adapter', name: voice.synthesizer.adapter.name, path: voice.path ?? '' },
    failure: voice.failure,
  });
  /** Reads the configured voice and loads its adapter; one that fails to load leaves the browser's. */
  const readVoice = async () => {
    try {
      const config = options.voice?.();
      if (config === undefined || config.provider === 'browser') {
        voice = { failure: null };
        return;
      }
      const adapter = await loadAdapter(config.provider);
      const synthesizer = new Synthesizer(adapter, config.options);
      voice = { synthesizer, path: config.provider, failure: null };
    } catch (error) {
      voice = { failure: messageOf(error) };
      log(`voice: ${messageOf(error)}`);
    }
  };
  /**
   * The voice being loaded, one load after another. Requests about the voice wait for it; the
   * rest of the daemon does not, since an adapter may take long to load (or never finish).
   */
  let voiceLoaded: Promise<void> = Promise.resolve();
  const loadVoice = () => {
    voiceLoaded = voiceLoaded.then(readVoice);
    return voiceLoaded;
  };

  /** The newer version found by the last check, told to every viewer. */
  let update: ViewerUpdate | undefined;
  /** The check under way: an open while it runs does not start another one. */
  let checking: Promise<void> | undefined;
  const checkUpdate = () => {
    if (checking !== undefined) return;
    checking = options
      .checkUpdate?.()
      .then((found) => {
        if (found === undefined || found.latest === update?.latest) return;
        update = found;
        broadcast({ type: 'update', update });
      })
      .catch((error: unknown) => log(`update check: ${messageOf(error)}`))
      .finally(() => {
        checking = undefined;
      });
  };

  /** Every viewer, of a walkthrough or of the list (`/ws`). */
  const viewers = new WebSocketServer({ noServer: true, maxPayload: MAX_VIEWER_MESSAGE_BYTES });
  const viewerCount = () =>
    [...viewers.clients].filter((viewer) => viewer.readyState === viewer.OPEN).length;
  const broadcast = (message: ServerMessage) => {
    for (const viewer of viewers.clients) sendTo(viewer, message);
  };
  const broadcastList = () => broadcast({ type: 'walkthroughs', walkthroughs: links() });

  /** `  pr-482  PR #482 "Title"`, one line per walkthrough. */
  const listLines = (list: WalkthroughLink[]) =>
    list.map(({ id, meta }) => `  ${id}  ${describeSource(meta)}`).join('\n');
  const unknown = (id: string) =>
    `There is no walkthrough ${JSON.stringify(id)}. ${
      walkthroughs.size === 0
        ? 'No walkthrough is open.'
        : `Open walkthroughs:\n${listLines(links())}`
    }`;
  const find = (id: string) => (WALKTHROUGH_ID.test(id) ? walkthroughs.get(id) : undefined);

  const closeWalkthrough = (walkthrough: Walkthrough) => {
    walkthroughs.delete(walkthrough.id);
    walkthrough.close();
    broadcastList();
  };

  /**
   * Opens a walkthrough: the one with the same origin if there is one, else a new one, closing
   * the one unused the longest without a viewer when there are already `maxWalkthroughs`.
   */
  const open = (input: SessionInput, session: Session): OpenReply | { refused: string } => {
    const view = { meta: session.meta, index: session.index };
    const same = [...walkthroughs.values()].find((walkthrough) => walkthrough.key === input.key);
    if (same !== undefined) {
      const updated = same.reopen(session);
      if (updated) broadcastList();
      // Unchanged, it keeps its session: the reply tells that one, not the request's.
      const kept = { meta: same.session.meta, index: same.session.index };
      return { ...kept, id: same.id, status: updated ? 'updated' : 'unchanged' };
    }
    let closed: WalkthroughLink | undefined;
    if (walkthroughs.size >= maxWalkthroughs) {
      const unwatched = [...walkthroughs.values()].filter((w) => w.viewerCount() === 0);
      const oldest = unwatched.sort((a, b) => a.lastUsed - b.lastUsed)[0];
      if (oldest === undefined) {
        return {
          refused: `${walkthroughs.size} walkthroughs are open, the most there can be, and all of them have a viewer:\n${listLines(links())}\nClose one with prwalk close --session <id>, then open again.`,
        };
      }
      closed = oldest.link;
      closeWalkthrough(oldest);
    }
    const id = walkthroughId(input.meta, input.key, new Set(walkthroughs.keys()));
    walkthroughs.set(id, new Walkthrough(id, input.key, session, context));
    broadcastList();
    return { ...view, id, status: 'opened', ...(closed !== undefined && { closed }) };
  };

  /** Restarts the idle countdown; it only runs while no viewer is connected. */
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const stillUsed = () => {
    clearTimeout(idleTimer);
    if (!options.idleMs || viewerCount() > 0) return;
    idleTimer = setTimeout(() => {
      close().then(() => options.onIdle?.());
    }, options.idleMs);
  };

  const close = () =>
    new Promise<void>((resolve) => {
      clearTimeout(idleTimer);
      for (const walkthrough of walkthroughs.values()) walkthrough.stop();
      for (const viewer of viewers.clients) viewer.terminate();
      server.close(() => resolve());
      server.closeAllConnections();
    });

  // Same-host check as for HTTP, plus Origin: browsers let any page open a WebSocket to
  // 127.0.0.1 (there is no CORS for them), so only the daemon's own page may listen.
  const ownHost = (host: string | undefined) =>
    host === `127.0.0.1:${port}` || host === `localhost:${port}`;
  const ownOrigin = (origin: string | undefined) =>
    origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      sendJson(res, 500, { error: messageOf(error) });
    });
  });

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    const match = /^\/ws(?:\/([^/]+))?$/.exec(path);
    const refusal =
      !ownHost(req.headers.host) || !ownOrigin(req.headers.origin)
        ? '403 Forbidden'
        : match === null
          ? '404 Not Found'
          : undefined;
    if (refusal !== undefined || match === null) {
      socket.end(`HTTP/1.1 ${refusal}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      return;
    }
    const id = match[1];
    viewers.handleUpgrade(req, socket, head, (viewer) => {
      viewer.on('error', () => viewer.terminate());
      viewer.on('close', () => {
        stillUsed();
        for (const walkthrough of walkthroughs.values()) walkthrough.detach(viewer);
      });
      clearTimeout(idleTimer);
      // A walkthrough that is not open (any more) is said so; the page then shows the list,
      // which this connection keeps up to date like `/ws`.
      const walkthrough = id === undefined ? undefined : find(id);
      if (walkthrough !== undefined) walkthrough.attach(viewer);
      else if (id !== undefined) sendTo(viewer, { type: 'closed' });
      if (walkthrough !== undefined && voice.synthesizer !== undefined) {
        sendTo(viewer, { type: 'voice', voice: viewerVoice() });
      }
      if (update !== undefined) sendTo(viewer, { type: 'update', update });
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    stillUsed();
    // Any web page open in the browser can send requests to 127.0.0.1. Checking Host defeats
    // DNS rebinding; the token (a custom header, and no CORS headers ever) defeats the rest.
    if (!ownHost(req.headers.host)) {
      return sendJson(res, 403, { error: 'forbidden host' });
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const route = `${req.method} ${path}`;
    const changes = req.method !== 'GET' && req.method !== 'HEAD';
    const token = req.headers[TOKEN_HEADER];
    const allowed = token === options.token || (route === 'POST /api/tts' && token === viewerToken);
    if (changes && !allowed) {
      return sendJson(res, 401, { error: 'missing or wrong token' });
    }

    const one = /^\/api\/w\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    if (one !== null) {
      const [, id = '', action] = one;
      const walkthrough = find(id);
      if (walkthrough === undefined) return sendJson(res, 404, { error: unknown(id) });
      if (action !== undefined) return walkthrough.handle(`${req.method} ${action}`, req, res);
      if (req.method !== 'DELETE') return sendJson(res, 404, { error: `no route for ${route}` });
      closeWalkthrough(walkthrough);
      return sendJson(res, 200, { ok: true });
    }

    switch (route) {
      case 'GET /api/health':
        return sendJson(res, 200, { ok: true, pid: process.pid });
      case 'GET /api/w':
        return sendJson(res, 200, {
          walkthroughs: [...walkthroughs.values()].map((walkthrough) => walkthrough.summary()),
        } satisfies ListReply);
      case 'POST /api/w': {
        const body = await readBody(req, maxBodyBytes);
        if (body === undefined) return sendJson(res, 413, { error: 'session is too large' });
        let input: SessionInput;
        let session: Session;
        try {
          input = sessionInputSchema.parse(JSON.parse(body));
          session = {
            meta: input.meta,
            patch: input.patch,
            index: buildDiffIndex(input.patch),
            contents: input.contents,
          };
        } catch (error) {
          return sendJson(res, 400, { error: `invalid session: ${messageOf(error)}` });
        }
        checkUpdate();
        const reply = open(input, session);
        if ('refused' in reply) return sendJson(res, 409, { error: reply.refused });
        return sendJson(res, 200, reply);
      }
      case 'GET /api/voice':
        await voiceLoaded;
        return sendJson(res, 200, voiceReply());
      case 'POST /api/voice':
        // Whatever the body says: the adapter only comes from the configuration.
        await readBody(req, MAX_VIEWER_MESSAGE_BYTES);
        await loadVoice();
        broadcast({ type: 'voice', voice: viewerVoice() });
        return sendJson(res, 200, voiceReply());
      case 'POST /api/tts': {
        const body = await readBody(req, MAX_VIEWER_MESSAGE_BYTES);
        if (body === undefined) return sendJson(res, 413, { error: 'sentence is too large' });
        let request: ReturnType<typeof ttsRequestSchema.parse>;
        try {
          request = ttsRequestSchema.parse(JSON.parse(body));
        } catch (error) {
          return sendJson(res, 400, { error: `invalid sentence: ${messageOf(error)}` });
        }
        await voiceLoaded;
        const { synthesizer } = voice;
        if (synthesizer === undefined) {
          return sendJson(res, 409, {
            error: 'No voice adapter is configured: the viewer speaks with the browser voice.',
          });
        }
        try {
          const { audio, mimeType } = await synthesizer.synthesize(request.text, request.lang);
          if (voice.synthesizer === synthesizer) voice.failure = null;
          res.writeHead(200, {
            'content-type': mimeType,
            'content-length': audio.length,
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          });
          res.end(audio);
          return;
        } catch (error) {
          const reason = messageOf(error);
          if (voice.synthesizer === synthesizer) voice.failure = reason;
          log(`voice ${synthesizer.adapter.name}: ${reason}`);
          return sendJson(res, 502, { error: `The voice adapter failed: ${reason}` });
        }
      }
      case 'POST /api/stop':
        res.on('finish', () => {
          close().then(() => options.onStop?.());
        });
        return sendJson(res, 200, { ok: true });
      default:
        if (req.method === 'GET' && !path.startsWith('/api/')) {
          // With one walkthrough open, the bare address is that walkthrough's page.
          const [only, ...others] = walkthroughs.keys();
          if (path === '/' && only !== undefined && others.length === 0) {
            res.writeHead(302, { location: `/w/${only}${url.search}` });
            res.end();
            return;
          }
          return serveViewer(res, path);
        }
        return sendJson(res, 404, { error: `no route for ${route}` });
    }
  }

  /**
   * A file of the compiled viewer; `/` (the list) and `/w/<id>` (a walkthrough) are its
   * index.html. Nothing outside webRoot.
   */
  async function serveViewer(res: ServerResponse, path: string): Promise<void> {
    if (!existsSync(resolve(webRoot, 'index.html'))) {
      return send(
        res,
        503,
        'text/plain; charset=utf-8',
        `The viewer is not built: ${webRoot} has no index.html. Run pnpm build in the prwalk folder.`,
      );
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(
        path === '/' || /^\/w\/[^/]+$/.test(path) ? '/index.html' : path,
      );
    } catch {
      return sendJson(res, 404, { error: 'not found' });
    }
    const file = resolve(webRoot, `.${decoded}`);
    const type = CONTENT_TYPES[extname(file)];
    const isFile = await stat(file).then(
      (info) => info.isFile(),
      () => false,
    );
    if (!file.startsWith(`${webRoot}${sep}`) || type === undefined || !isFile) {
      return sendJson(res, 404, { error: 'not found' });
    }
    res.writeHead(200, {
      'content-type': type,
      'x-content-type-options': 'nosniff',
      'content-security-policy': viewerPolicy(port),
    });
    res.end(await readFile(file));
  }

  return new Promise((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      reject(
        error.code === 'EADDRINUSE'
          ? new Error(
              `port ${options.port} is already in use. Choose another one with --port or PRWALK_PORT.`,
            )
          : error,
      );
    });
    server.listen(options.port, '127.0.0.1', () => {
      port = (server.address() as { port: number }).port;
      stillUsed();
      checkUpdate();
      resolve({ port, close });
    });
    // The viewers learn the adapter's voice once it has loaded.
    loadVoice().then(() => {
      if (voice.synthesizer !== undefined) broadcast({ type: 'voice', voice: viewerVoice() });
    });
  });
}

/**
 * What the viewer's pages may load and contact: scripts, connections and audio only from its own
 * origin, the WebSocket included (named in full, since not every browser counts ws: as 'self').
 * No eval: the syntax highlighter uses its JavaScript regex engine, not WebAssembly.
 */
function viewerPolicy(port: number): string {
  return [
    "default-src 'none'",
    "script-src 'self'",
    // @pierre/diffs writes <style> elements and style attributes into its shadow DOM.
    "style-src 'self' 'unsafe-inline'",
    `connect-src 'self' ws://127.0.0.1:${port} ws://localhost:${port}`,
    // The audio of a voice adapter, fetched from the daemon and played from a blob.
    "media-src 'self' blob:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}
