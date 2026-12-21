import { execFileSync } from 'node:child_process';
import { chmodSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, repo, tempDir } from '../../test/git-repo.js';
import type { Contents } from '../shared/session.js';
import { createContentReader, MAX_FILE_BYTES } from './contents.js';

const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const MERGE_BASE = 'c'.repeat(40);
const github: Contents = {
  kind: 'github',
  host: 'github.com',
  repo: 'acme/app',
  base: BASE,
  head: HEAD,
};

/** A fake `gh` on its own PATH that runs `body` and logs its arguments to `calls.log`. */
function fakeGh(body: string): { env: NodeJS.ProcessEnv; calls: () => string[] } {
  const dir = tempDir();
  const log = join(dir, 'calls.log');
  const script = join(dir, 'gh');
  writeFileSync(script, `#!/bin/sh\necho "$*" >> "${log}"\n${body}\n`);
  chmodSync(script, 0o755);
  return {
    env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` },
    calls: () => readFileSync(log, 'utf8').trim().split('\n'),
  };
}

/** A repository whose base commit has `a.txt`, with an uncommitted change on top of it. */
function localRepo(): { dir: string; contents: Contents } {
  const dir = repo();
  const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
  writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n');
  return { dir, contents: { kind: 'local', root: dir, base } };
}

const notInDiff = () => false;

describe('reading local files', () => {
  it('reads the new side from the working tree and the old side from the base commit', async () => {
    const { contents } = localRepo();
    const reader = createContentReader(contents, { inDiff: notInDiff });

    expect(await reader.read('a.txt', 'new')).toBe('one\ntwo\n');
    expect(await reader.read('a.txt', 'old')).toBe('one\n');
  });

  it('only reads files git tracks inside the repository', async () => {
    const { dir, contents } = localRepo();
    const outside = join(tempDir(), 'secret.txt');
    writeFileSync(outside, 'secret\n');
    symlinkSync(outside, join(dir, 'link.txt'));
    writeFileSync(join(dir, '.gitignore'), '.env\n');
    writeFileSync(join(dir, '.env'), 'TOKEN=1\n');
    git(dir, 'add', 'link.txt', '.gitignore');
    const reader = createContentReader(contents, { inDiff: notInDiff });

    for (const path of ['../secret.txt', 'link.txt', '.env', '.git/config']) {
      await expect(reader.read(path, 'new'), path).rejects.toThrow(/cannot be shown/);
    }

    writeFileSync(join(dir, 'added.txt'), 'added\n');
    await expect(reader.read('added.txt', 'new')).rejects.toThrow(/cannot be shown/);
    const inDiff = (path: string) => path === 'added.txt';
    expect(await createContentReader(contents, { inDiff }).read('added.txt', 'new')).toBe(
      'added\n',
    );
  });

  it('says when a file does not exist on a side', async () => {
    const { dir, contents } = localRepo();
    writeFileSync(join(dir, 'b.txt'), 'new\n');
    git(dir, 'add', 'b.txt');
    const reader = createContentReader(contents, { inDiff: notInDiff });

    await expect(reader.read('b.txt', 'old')).rejects.toThrow(
      'b.txt does not exist on the old side.',
    );
    await expect(reader.read('nope.txt', 'new')).rejects.toThrow(
      'nope.txt does not exist on the new side.',
    );
  });

  it('refuses a file larger than 1 MiB, and a binary file', async () => {
    const { dir, contents } = localRepo();
    writeFileSync(join(dir, 'big.txt'), 'x'.repeat(MAX_FILE_BYTES + 1));
    writeFileSync(join(dir, 'logo.png'), Buffer.from([0x89, 0x50, 0x00, 0x0a]));
    git(dir, 'add', 'big.txt', 'logo.png');
    const reader = createContentReader(contents, { inDiff: notInDiff });

    await expect(reader.read('big.txt', 'new')).rejects.toThrow(
      'big.txt is larger than 1 MiB: it cannot be shown.',
    );
    git(dir, 'commit', '-qm', 'big');
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    const committed = createContentReader({ ...contents, base: head }, { inDiff: notInDiff });
    await expect(committed.read('big.txt', 'old')).rejects.toThrow(
      'big.txt is larger than 1 MiB: it cannot be shown.',
    );
    await expect(reader.read('logo.png', 'new')).rejects.toThrow(
      'logo.png is a binary file: it has no lines to show.',
    );
  });
});

describe('a local repository that is gone', () => {
  it('says the file cannot be read, on either side', async () => {
    const { dir, contents } = localRepo();
    rmSync(dir, { recursive: true });
    const reader = createContentReader(contents, { inDiff: notInDiff });

    await expect(reader.read('a.txt', 'new')).rejects.toThrow(
      `Could not read a.txt on the new side: the repository ${dir} is not there any more.`,
    );
    await expect(reader.read('a.txt', 'old')).rejects.toThrow(
      /^Could not read a\.txt on the old side: fatal: cannot change to/,
    );
  });
});

describe('reading files of a GitHub PR', () => {
  it('asks gh for the head, and for the old side at the commit the PR branched from, once each', async () => {
    const gh = fakeGh(
      `case "$*" in *compare*) echo "${MERGE_BASE}";; *ref=${HEAD}*) printf 'new\\n';; *ref=${MERGE_BASE}*) printf 'old\\n';; esac`,
    );
    const reader = createContentReader(github, { inDiff: notInDiff, env: gh.env });

    expect(await reader.read('src/a b.ts', 'new')).toBe('new\n');
    expect(await reader.read('src/a b.ts', 'new')).toBe('new\n');
    expect(await reader.read('src/a b.ts', 'old')).toBe('old\n');
    const raw = '--hostname github.com -H Accept: application/vnd.github.raw';
    expect(gh.calls()).toEqual([
      `api ${raw} repos/acme/app/contents/src/a%20b.ts?ref=${HEAD}`,
      `api --hostname github.com repos/acme/app/compare/${BASE}...${HEAD} --jq .merge_base_commit.sha`,
      `api ${raw} repos/acme/app/contents/src/a%20b.ts?ref=${MERGE_BASE}`,
    ]);
  });

  it('tells a file GitHub does not have from a failing gh', async () => {
    const missing = fakeGh(`echo "gh: Not Found (HTTP 404)" >&2; exit 1`);
    await expect(
      createContentReader(github, { inDiff: notInDiff, env: missing.env }).read('x.ts', 'new'),
    ).rejects.toThrow('x.ts does not exist on the new side.');

    // For a folder or a submodule GitHub answers JSON about it, even when asked for the raw file.
    const notFiles = fakeGh(
      `case "$*" in *contents/src?*) echo '[{"name":"a.ts","path":"src/a.ts","type":"file"}]';; *) echo '{"type":"submodule","path":"lib","submodule_git_url":"x"}';; esac`,
    );
    const reader = createContentReader(github, { inDiff: notInDiff, env: notFiles.env });
    await expect(reader.read('src', 'new')).rejects.toThrow('src does not exist on the new side.');
    await expect(reader.read('lib', 'new')).rejects.toThrow('lib does not exist on the new side.');

    // Fails once, then answers: the failure is not kept.
    const failing = fakeGh(
      `[ -f "$0.ok" ] && { printf 'x\\n'; exit 0; }; touch "$0.ok"; echo "error connecting to api.github.com" >&2; exit 1`,
    );
    const retrying = createContentReader(github, { inDiff: notInDiff, env: failing.env });
    await expect(retrying.read('x.ts', 'new')).rejects.toThrow(
      'Could not read x.ts on the new side: error connecting to api.github.com',
    );
    expect(await retrying.read('x.ts', 'new')).toBe('x\n');
    expect(failing.calls()).toHaveLength(2);
  });

  it('reads no old side when GitHub does not say where the PR branched from', async () => {
    // Fails once, then answers: the next read asks again.
    const failing = fakeGh(
      `[ -f "$0.ok" ] || { touch "$0.ok"; echo "gh: Bad credentials (HTTP 401)" >&2; exit 1; }; case "$*" in *compare*) echo "${MERGE_BASE}";; *) printf 'old\\n';; esac`,
    );
    const reader = createContentReader(github, { inDiff: notInDiff, env: failing.env });
    await expect(reader.read('x.ts', 'old')).rejects.toThrow(
      'Could not find where the PR branched from, to read x.ts on the old side: gh: Bad credentials (HTTP 401)',
    );
    expect(failing.calls()).toHaveLength(1);
    expect(await reader.read('x.ts', 'old')).toBe('old\n');
    expect(failing.calls()).toHaveLength(3);

    const empty = fakeGh('echo null');
    await expect(
      createContentReader(github, { inDiff: notInDiff, env: empty.env }).read('x.ts', 'old'),
    ).rejects.toThrow('Could not find where the PR branched from, to read x.ts on the old side');
    expect(empty.calls()).toHaveLength(1);
  });

  it('says when gh is not installed', async () => {
    const reader = createContentReader(github, { inDiff: notInDiff, env: { PATH: tempDir() } });
    await expect(reader.read('x.ts', 'new')).rejects.toThrow(
      'gh is not installed or not on the PATH',
    );
  });
});
