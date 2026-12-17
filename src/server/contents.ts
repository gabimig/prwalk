import { execFile } from 'node:child_process';
import { readFile, realpath, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { isRepoPath } from '../shared/script.js';
import type { Contents } from '../shared/session.js';

/** The largest file the daemon reads; the viewer could not show a larger one anyway. */
export const MAX_FILE_BYTES = 1024 * 1024;

export type Side = 'new' | 'old';

/** Why a file cannot be read, and the HTTP status that says it. */
export class ContentError extends Error {
  constructor(
    message: string,
    readonly status: 422 | 502,
  ) {
    super(message);
  }
}

/** Reads whole files of one walkthrough, keeping what it has read for as long as it lives. */
export type ContentReader = { read(path: string, side: Side): Promise<string> };

export type ReaderOptions = {
  /** Whether a path is a file of the diff: those are read even if git does not track them. */
  inDiff: (path: string) => boolean;
  /** The environment gh and git run with (default: the daemon's). */
  env?: NodeJS.ProcessEnv;
};

/**
 * Reads the files of a walkthrough where `contents` says: through `gh api` for a PR (the head for
 * the new side, the commit it branched from for the old one), and from the repository for local
 * changes (the working tree for the new side, the base commit for the old one). Commands always
 * run with an argument list, never a shell. A local file is only read if git tracks it (or it is
 * in the diff) and it is inside the repository once links are followed: never `.git/`, an
 * ignored file like `.env`, or anything a link points to outside.
 */
export function createContentReader(contents: Contents, options: ReaderOptions): ContentReader {
  const read =
    contents.kind === 'github' ? githubReader(contents, options) : localReader(contents, options);
  const cache = new Map<string, Promise<string>>();
  return {
    read(path, side) {
      if (!isRepoPath(path)) {
        return Promise.reject(
          new ContentError(
            `${JSON.stringify(path)} cannot be shown: give a path from the root of the repository.`,
            422,
          ),
        );
      }
      const key = `${side}:${path}`;
      let reading = cache.get(key);
      if (reading === undefined) {
        reading = read(path, side).then((bytes) => decode(path, bytes));
        // A failure may not last (the network, a login): the next request tries again.
        reading.catch(() => cache.delete(key));
        cache.set(key, reading);
      }
      return reading;
    },
  };
}

/** How many lines a file has, as an editor numbers them. */
export function lineCount(text: string): number {
  if (text === '') return 0;
  const lines = text.split('\n').length;
  return text.endsWith('\n') ? lines - 1 : lines;
}

type Read = (path: string, side: Side) => Promise<Buffer>;

function githubReader(
  { host, repo, base, head }: Extract<Contents, { kind: 'github' }>,
  { env }: ReaderOptions,
): Read {
  // The PR's diff is against the commit its branch forked from, not the base branch's tip.
  let mergeBase: Promise<string> | undefined;
  const findMergeBase = async () => {
    const result = await run(
      'gh',
      [
        'api',
        '--hostname',
        host,
        `repos/${repo}/compare/${base}...${head}`,
        '--jq',
        '.merge_base_commit.sha',
      ],
      env,
    );
    const sha = result.ok ? result.stdout.toString('utf8').trim() : '';
    if (!/^[0-9a-f]{40}$/.test(sha))
      throw new Error(result.ok ? 'GitHub did not say.' : result.stderr);
    return sha;
  };
  return async (path, side) => {
    let ref = head;
    if (side === 'old') {
      mergeBase ??= findMergeBase();
      mergeBase.catch(() => {
        mergeBase = undefined;
      });
      try {
        ref = await mergeBase;
      } catch (error) {
        throw new ContentError(
          `Could not find where the PR branched from, to read ${path} on the old side: ${(error as Error).message}`,
          502,
        );
      }
    }
    const encoded = path.split('/').map(encodeURIComponent).join('/');
    const result = await run(
      'gh',
      [
        'api',
        '--hostname',
        host,
        '-H',
        'Accept: application/vnd.github.raw',
        `repos/${repo}/contents/${encoded}?ref=${ref}`,
      ],
      env,
    );
    if (result.ok) {
      if (isAboutNotAFile(path, result.stdout)) throw missing(path, side);
      return result.stdout;
    }
    if (result.tooLarge) throw tooLarge(path);
    if (/HTTP 404/.test(result.stderr)) throw missing(path, side);
    throw new ContentError(`Could not read ${path} on the ${side} side: ${result.stderr}`, 502);
  };
}

/**
 * Whether GitHub answered JSON about a folder (the listing of what is in it) or a submodule
 * instead of a file's bytes, as it does even when asked for the raw file. Only JSON that names
 * `path` itself, or what is under it, counts, so a JSON file in the repository is still read.
 */
function isAboutNotAFile(path: string, bytes: Buffer): boolean {
  const first = bytes.find(
    (byte) => byte !== 0x20 && byte !== 0x0a && byte !== 0x0d && byte !== 0x09,
  );
  if (first !== 0x5b && first !== 0x7b) return false; // [ or {
  let body: unknown;
  try {
    body = JSON.parse(bytes.toString('utf8'));
  } catch {
    return false;
  }
  const entry = (value: unknown) =>
    typeof value === 'object' && value !== null
      ? (value as { path?: unknown; type?: unknown })
      : {};
  if (Array.isArray(body)) {
    return (
      body.length > 0 &&
      body.every((item) => {
        const child = entry(item).path;
        return typeof child === 'string' && child.startsWith(`${path}/`);
      })
    );
  }
  const about = entry(body);
  return about.path === path && about.type !== 'file';
}

function localReader(
  { root, base }: Extract<Contents, { kind: 'local' }>,
  { inDiff, env }: ReaderOptions,
): Read {
  // In English whatever the user's language, so its messages can be told apart.
  const git = (...args: string[]) =>
    run('git', ['-C', root, ...args], { ...(env ?? process.env), LC_ALL: 'C' });
  return async (path, side) => {
    if (side === 'old') {
      const result = await git('cat-file', 'blob', `${base}:${path}`);
      if (result.ok) return result.stdout;
      if (result.tooLarge) throw tooLarge(path);
      if (/does not exist|but not in|bad file/.test(result.stderr)) throw missing(path, side);
      throw new ContentError(`Could not read ${path} on the old side: ${result.stderr}`, 502);
    }
    const realRoot = await realpath(root).catch(() => {
      throw new ContentError(
        `Could not read ${path} on the new side: the repository ${root} is not there any more.`,
        502,
      );
    });
    let real: string;
    try {
      real = await realpath(join(realRoot, path));
    } catch {
      throw missing(path, side);
    }
    const inside = relative(realRoot, real);
    if (!real.startsWith(`${realRoot}${sep}`) || !(inDiff(inside) || (await isTracked(inside)))) {
      throw new ContentError(
        `${path} cannot be shown: only files git tracks inside the repository can.`,
        422,
      );
    }
    const info = await stat(real);
    if (!info.isFile()) throw missing(path, side);
    if (info.size > MAX_FILE_BYTES) throw tooLarge(path);
    return readFile(real);
  };

  async function isTracked(path: string): Promise<boolean> {
    const result = await git('--literal-pathspecs', 'ls-files', '--cached', '-z', '--', path);
    return result.ok && result.stdout.toString('utf8').split('\0').includes(path);
  }
}

function decode(path: string, bytes: Buffer): string {
  if (bytes.length > MAX_FILE_BYTES) throw tooLarge(path);
  if (bytes.includes(0)) {
    throw new ContentError(`${path} is a binary file: it has no lines to show.`, 422);
  }
  return bytes.toString('utf8');
}

function missing(path: string, side: Side): ContentError {
  return new ContentError(`${path} does not exist on the ${side} side.`, 422);
}

function tooLarge(path: string): ContentError {
  return new ContentError(`${path} is larger than 1 MiB: it cannot be shown.`, 422);
}

type Result = { ok: true; stdout: Buffer } | { ok: false; stderr: string; tooLarge: boolean };

const INSTALL_HINT: Record<string, string> = {
  gh: 'Install it from https://cli.github.com and run "gh auth login".',
  git: 'Install it from https://git-scm.com.',
};

/** Runs a command with an argument list, its output capped just over the largest file. */
function run(command: string, args: string[], env: NodeJS.ProcessEnv | undefined): Promise<Result> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { env: env ?? process.env, encoding: 'buffer', maxBuffer: MAX_FILE_BYTES + 1 },
      (error, stdout, stderr) => {
        if (error === null) return resolve({ ok: true, stdout });
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          return reject(
            new ContentError(
              `${command} is not installed or not on the PATH. ${INSTALL_HINT[command]}`,
              502,
            ),
          );
        }
        resolve({
          ok: false,
          stderr: stderr.toString('utf8').trim() || error.message,
          tooLarge: code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
        });
      },
    );
  });
}
