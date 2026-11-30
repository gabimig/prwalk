// Records docs/media/demo.gif: the walkthrough in script.json on the example diff, then a
// question answered aside. Needs `pnpm build`, Playwright's Chromium and ffmpeg on PATH.
// Run from the repository root: node docs/media/demo/record.mjs
// It uses its own PRWALK_HOME (a temporary folder), port 4631 and no update check, and stops
// its daemon at the end, so it never touches an installed prwalk.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../../node_modules/@playwright/test/index.mjs';

const root = resolve(fileURLToPath(import.meta.url), '../../../..');
const here = join(root, 'docs/media/demo');
const out = join(root, 'docs/media/demo.gif');
const speed = 1.7;
const work = mkdtempSync(join(tmpdir(), 'prwalk-demo-'));
const env = {
  ...process.env,
  PRWALK_HOME: join(work, 'home'),
  PRWALK_PORT: process.env.PRWALK_PORT ?? '4631',
  PRWALK_UPDATE_CHECK: '0',
};

function prwalk(...args) {
  return execFileSync('node', [join(root, 'dist/cli/index.js'), ...args], {
    cwd: root,
    env,
    encoding: 'utf8',
  });
}

const opened = prwalk(
  'open',
  '--patch',
  'test/fixtures/example.diff',
  '--title',
  'Limit failed login attempts',
);
const url = opened.match(/http:\/\/\S+/)?.[0];
if (!url) throw new Error(`No viewer URL in: ${opened}`);
prwalk('play', join(here, 'script.json'));

const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    viewport: { width: 960, height: 600 },
    locale: 'en-US',
    colorScheme: 'light',
    recordVideo: { dir: work, size: { width: 960, height: 600 } },
  });
  const videoStart = Date.now();
  const page = await context.newPage();
  await page.goto(`${url}?voice=silent&speed=${speed}`);
  // The voice label says "silent (subtitles only)": true here, but not what a user hears.
  await page.addStyleTag({ content: '.pr-meta > span.badge:last-of-type { display: none; }' });
  const start = page.getByRole('button', { name: 'Start', exact: true });
  await start.waitFor();
  await page.waitForTimeout(800);
  await start.click();
  const startedAt = (Date.now() - videoStart) / 1000;

  // Pause once the last sentence of the controller step has been on screen for a moment.
  await page.getByText('A blocked email gets a 429.').first().waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1300);
  await page.keyboard.press('Space');
  await page.waitForTimeout(700);
  const answer = 'Five attempts in fifteen minutes. Both come from the environment.';
  prwalk(
    'say',
    answer,
    '--question',
    'What are the default limits?',
    '--file',
    'src/config/auth.ts',
    '--lines',
    '6-7',
  );
  await page.getByText(answer).first().waitFor();
  await page.waitForTimeout((900 + answer.length * 55) / speed + 1800);
  const endedAt = (Date.now() - videoStart) / 1000;

  const video = page.video();
  await context.close();
  const webm = join(work, 'demo.webm');
  renameSync(await video.path(), webm);

  // Trim to the walkthrough (from just before Start to the end), 820 px wide, 10 fps.
  const from = Math.max(0, startedAt - 0.4).toFixed(2);
  const length = (endedAt - startedAt + 0.4).toFixed(2);
  const filters = 'fps=10,scale=820:-1:flags=lanczos';
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-ss', from, '-t', length, '-i', webm,
    '-vf', `${filters},palettegen=max_colors=96:stats_mode=diff`, join(work, 'palette.png')]);
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-ss', from, '-t', length, '-i', webm,
    '-i', join(work, 'palette.png'), '-lavfi',
    `${filters}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`, out]);
  console.log(`${out}: ${length} s, ${(statSync(out).size / 1e6).toFixed(1)} MB`);
} finally {
  await browser.close();
  prwalk('stop');
  rmSync(work, { recursive: true, force: true });
}
