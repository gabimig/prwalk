import { expect, test } from '@playwright/test';
import { openAndStart, startDaemon, stopDaemon } from './daemon.js';

test.afterEach(stopDaemon);

test('a transport button shows its card on hover and on keyboard focus', async ({ page }) => {
  const daemon = await startDaemon();
  await openAndStart(page, daemon, 1);

  const previous = page.getByRole('button', { name: 'Paso anterior' });
  const card = previous.locator('.hover-card');
  await expect(card).toBeHidden();

  await previous.hover();
  await expect(card).toBeVisible();
  await expect(card).toHaveText('Paso anterior · ←');

  await page.mouse.move(600, 10);
  await expect(card).toBeHidden();

  await page.keyboard.press('Shift');
  await previous.focus();
  await expect(card).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
});
