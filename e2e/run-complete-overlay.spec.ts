import { expect, test, type Page } from '@playwright/test';
import { open, playToEnd, setMode, setNum } from './helpers';

// The run-complete overlay appears when a run reaches its end, on whichever tab is open,
// with Restart (primary) and Check metrics (secondary).

async function shortRun(page: Page) {
  await open(page);
  await setMode(page, 'beginner');
  await page.getByTestId('preset-retry-storm').click();
  await setNum(page, 'f-duration', 10); // 10 s keeps the run short
}

test('run-complete overlay shows when the run ends on the Monitor tab', async ({ page }) => {
  await shortRun(page);
  await page.getByTestId('tab-monitor').click();
  await playToEnd(page);

  const overlay = page.getByTestId('run-complete');
  await expect(overlay).toBeVisible();
  await expect(page.getByTestId('overlay-restart')).toBeVisible();

  // Already on Monitor: Check metrics just reveals the charts underneath.
  await page.getByTestId('overlay-metrics').click();
  await expect(overlay).toHaveCount(0);
  await expect(page.getByTestId('tab-monitor')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('chart-status')).toBeVisible();
});

test('run-complete overlay on the Build tab: Check metrics opens Monitor, Restart starts over', async ({ page }) => {
  await shortRun(page);
  await playToEnd(page);

  await expect(page.getByTestId('run-complete')).toBeVisible();
  await page.getByTestId('overlay-metrics').click();
  await expect(page.getByTestId('run-complete')).toHaveCount(0);
  await expect(page.getByTestId('tab-monitor')).toHaveAttribute('aria-selected', 'true');

  // Back to Build: the overlay stays dismissed for this run; the toolbar Restart starts a new one.
  await page.getByTestId('tab-build').click();
  await expect(page.getByTestId('run-complete')).toHaveCount(0);

  // A second finish shows it again, and its Restart button resets the run.
  await page.getByTestId('new-run').click();
  await page.waitForFunction(() => window.__sim.tick === 0);
  await playToEnd(page);
  await expect(page.getByTestId('run-complete')).toBeVisible();
  await page.getByTestId('overlay-restart').click();
  await page.waitForFunction(() => window.__sim.tick === 0);
  await expect(page.getByTestId('run-complete')).toHaveCount(0);
});
