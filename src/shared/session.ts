import { z } from 'zod';
import type { DiffIndex } from './diff.js';
import type { AsideReport } from './events.js';
import type { PlaybackState } from './playback.js';

/** Where a walkthrough's diff came from. A patch file has no branches: both refs are empty. */
export const sessionMetaSchema = z.strictObject({
  kind: z.enum(['github', 'local', 'patch']),
  title: z.string(),
  number: z.int().positive().optional(),
  url: z.string().optional(),
  headRef: z.string(),
  baseRef: z.string(),
});

export type SessionMeta = z.infer<typeof sessionMetaSchema>;

const commit = z
  .string()
  .regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/, { error: 'must be a full commit id' });

/**
 * Where the daemon reads whole files of a walkthrough from, when it has to show more than the
 * diff: a PR's repository on GitHub (its host, `owner/name`, and the commits of its base branch
 * and head when it was opened), or a local repository (its folder, and the commit local changes
 * are compared against; the new side is the working tree). A patch file has none.
 */
export const contentsSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('github'),
    host: z.string().regex(/^[a-z0-9.-]+(:\d+)?$/i),
    repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
    base: commit,
    head: commit,
  }),
  z.strictObject({ kind: z.literal('local'), root: z.string().min(1), base: commit }),
]);

export type Contents = z.infer<typeof contentsSchema>;

/**
 * What the CLI hands the daemon to open a walkthrough: `POST /api/w`. `key` names the origin
 * (the PR's URL; the repository, base and branch of local changes; the patch file's path): an
 * open with the same key is the same walkthrough. It is never shown in the viewer.
 */
export const sessionInputSchema = z.strictObject({
  meta: sessionMetaSchema,
  key: z.string().min(1),
  patch: z.string(),
  contents: contentsSchema.optional(),
});

export type SessionInput = z.infer<typeof sessionInputSchema>;

/** What the daemon answers on `GET /api/w/<id>/session`. */
export type SessionView = { meta: SessionMeta; index: DiffIndex };

/**
 * `GET /api/w/<id>/session` also says how many viewers are connected, whether whole files can be
 * read (`GET /api/w/<id>/file`) and, only while a script is loaded, the last playback position
 * the active viewer reported and the answer it is saying.
 */
export type SessionReply = SessionView & {
  viewers: number;
  contents?: true;
  playback?: PlaybackState;
  aside?: AsideReport | null;
};

/** `PR #482 "Title"`, `patch "name"` or `local changes on <branch> (base <base>)`. */
export function describeSource(meta: SessionMeta): string {
  if (meta.kind === 'github') return `PR #${meta.number} "${meta.title}"`;
  if (meta.kind === 'patch') return `patch ${JSON.stringify(meta.title)}`;
  return `local changes on ${meta.headRef} (base ${meta.baseRef})`;
}

/** A walkthrough's id: what its URL (`/w/<id>`) and `--session <id>` name. */
export const WALKTHROUGH_ID = /^[a-z0-9-]{1,40}$/;
const MAX_ID = 40;

/**
 * The id of a walkthrough, from its origin: `pr-482` for a PR, the branch for local changes, the
 * file name without its extension for a patch. When another origin already has it (`taken`), a
 * suffix: `pr-482-2`, `pr-482-3`...
 */
export function walkthroughId(meta: SessionMeta, key: string, taken: ReadonlySet<string>): string {
  const name =
    meta.kind === 'github' && meta.number !== undefined
      ? `pr-${meta.number}`
      : meta.kind === 'patch'
        ? (key.split(/[\\/]/).at(-1) ?? '').replace(/\.[^.]*$/, '')
        : meta.kind === 'local'
          ? meta.headRef
          : meta.title;
  const base = slug(name) || 'walkthrough';
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const id = `${trimHyphens(base.slice(0, MAX_ID - suffix.length))}${suffix}`;
    if (!taken.has(id)) return id;
  }
}

function slug(text: string): string {
  const plain = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');
  return trimHyphens(trimHyphens(plain).slice(0, MAX_ID));
}

function trimHyphens(text: string): string {
  return text.replace(/^-+|-+$/g, '');
}
