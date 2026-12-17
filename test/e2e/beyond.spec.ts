import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { git, repo, tempDir } from '../git-repo.js';

const bin = fileURLToPath(new URL('../../dist/cli/index.js', import.meta.url));

/** src/rate.ts: a function over lines 2-38 whose line 20 the branch changes. */
const rate = (changed: boolean) =>
  [
    '// Rate limiting.',
    'export function limit(attempts: number): boolean {',
    ...Array.from({ length: 34 }, (_, i) => {
      const n = i + 3;
      return `  const step${n} = ${n === 20 && changed ? 200 : n};`;
    }),
    '  return attempts < step3;',
    '}',
    '',
    'export const done = true;',
  ].join('\n');

let run: ((...args: string[]) => string) | undefined;

test.afterEach(() => {
  run?.('stop');
  run = undefined;
});

/**
 * Local changes to a repository (src/rate.ts changed, src/config.ts not), opened with prwalk open
 * in a daemon of its own; returns the viewer's address.
 */
function openLocalChanges(): string {
  const dir = repo();
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src/rate.ts'), `${rate(false)}\n`);
  writeFileSync(join(dir, 'src/config.ts'), 'export const config = {\n  max: 5,\n};\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'base');
  git(dir, 'checkout', '-qb', 'feature');
  writeFileSync(join(dir, 'src/rate.ts'), `${rate(true)}\n`);
  const env = { ...process.env, PRWALK_HOME: tempDir(), PRWALK_PORT: '0' };
  run = (...args) =>
    execFileSync(process.execPath, [bin, ...args], { cwd: dir, env, encoding: 'utf8' });
  const url = run('open').match(/Viewer: (\S+)/)?.[1];
  if (url === undefined) throw new Error('prwalk open printed no viewer');
  return url;
}

const selectedLines = (page: Page) => page.locator('[data-line][data-selected-line]');

test('a focus on a whole function shows the code around the change, the changed lines still coloured', async ({
  page,
}) => {
  const url = openLocalChanges();
  await page.goto(url);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('feature');

  run?.('focus', 'src/rate.ts', '--lines', '2-38');

  const selected = selectedLines(page);
  await expect(selected.first()).toHaveText('export function limit(attempts: number): boolean {');
  await expect(selected.last()).toHaveText('}');
  await expect(selected.first()).toHaveAttribute('data-line-type', 'context-expanded');
  await expect(page.locator('[data-line][data-line-type="change-addition"]')).toHaveText(
    '  const step20 = 200;',
  );
  await expect(page.locator('[data-line][data-line-type="change-deletion"]')).toHaveText(
    '  const step20 = 20;',
  );
});

test('a focus on a file the PR does not touch shows it, labelled as not changed', async ({
  page,
}) => {
  const url = openLocalChanges();
  await page.goto(url);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('feature');

  run?.('focus', 'src/config.ts', '--lines', '2');

  await expect(page.locator('.file-head')).toContainText('Not changed in this PR');
  await expect(page.locator('.file-head .path')).toHaveText('src/config.ts');
  await expect(selectedLines(page)).toHaveText(['  max: 5,']);
});

test('the person opens up more lines above a change', async ({ page }) => {
  const url = openLocalChanges();
  await page.goto(url);
  run?.('focus', 'src/rate.ts', '--lines', '20');
  await expect(selectedLines(page)).toHaveText(['  const step20 = 200;']);
  const first = page.locator('[data-line]', { hasText: 'export function limit' });
  await expect(first).toHaveCount(0);

  await page.locator('[data-expand-button]').first().click();

  await expect(first).toHaveCount(1);
});
