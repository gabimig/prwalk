import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import example from '../fixtures/example-script.json' with { type: 'json' };
import { type Daemon, startDaemon, stopDaemon } from './daemon.js';

test.afterEach(stopDaemon);

const patch = readFileSync(new URL('../fixtures/example.diff', import.meta.url), 'utf8');
const who = (page: Page) => page.locator('.who');
const currentStep = (page: Page) => page.locator('.step[aria-current="step"]');

/** A second walkthrough, `other`, on the same diff from another origin, with the same script. */
async function openOther(daemon: Daemon, script = true): Promise<void> {
  await daemon.send('POST', '/api/w', {
    meta: { kind: 'patch', title: 'Second walkthrough', headRef: '', baseRef: '' },
    key: '/fixtures/other.diff',
    patch,
  });
  if (script) await daemon.send('PUT', '/api/w/other/script', example);
}

test('two tabs play two walkthroughs, each keeps its own position, and the header links to the other', async ({
  page,
  context,
}) => {
  const daemon = await startDaemon();
  await openOther(daemon);
  const second = await context.newPage();
  await page.goto(`${daemon.url}w/example?voice=silent&speed=2`);
  await second.goto(`${daemon.url}w/other?voice=silent&speed=2`);
  for (const tab of [page, second]) await tab.getByRole('button', { name: 'Empezar' }).click();

  await page.getByRole('button', { name: '4. loginController · bloqueo' }).click();
  await page.keyboard.press('Space');
  await expect(who(page)).toHaveText('En pausa · paso 4, frase 1');
  await second.keyboard.press('Space');
  await expect(currentStep(second)).toHaveText('1. Resumen');
  await expect
    .poll(() => daemon.prwalk('status', '--session', 'example'))
    .toContain('Playback: paused, step 4 of 8');
  await expect
    .poll(() => daemon.prwalk('status', '--session', 'other'))
    .toContain('Playback: paused, step 1 of 8');

  await expect(page).toHaveTitle('Add login rate limit · PRWalk');
  await expect(second).toHaveTitle('Second walkthrough · PRWalk');
  await page.locator('.others summary').click();
  const link = page.getByRole('link', { name: /Second walkthrough/ });
  await expect(link).toHaveAttribute('href', '/w/other?voice=silent&speed=2');
});

test('the list shows the walkthroughs open, and a page whose walkthrough is not open says so', async ({
  page,
}) => {
  const daemon = await startDaemon();
  await openOther(daemon, false);
  await page.goto(daemon.url);
  await expect(page.locator('.walkthroughs a')).toHaveText([
    /^Add login rate limit/,
    /^Second walkthrough/,
  ]);

  await page.goto(`${daemon.url}w/nope`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'The walkthrough “nope” is not open',
  );

  await page.goto(`${daemon.url}w/other`);
  await expect(page.locator('.pr-title')).toContainText('Second walkthrough');
  await daemon.send('DELETE', '/api/w/other', null);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'The walkthrough “other” is not open',
  );
  await expect(page.locator('.walkthroughs a')).toHaveText([/^Add login rate limit/]);
  // Opened again (same origin, same id), the page shows it again by itself.
  await openOther(daemon, false);
  await expect(page.locator('.pr-title')).toContainText('Second walkthrough');
});
