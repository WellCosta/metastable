import { expect, test } from '@playwright/test';
import { open, playToEnd, setMode, setNum } from './helpers';

// E2E-3: intervention and before/after comparison.
// Covers FR-8 baseline overlay, delta table and diff; FR-9 presets; FR-2.2 retry policies.
test('E2E-3 a retry storm baseline vs backoff + jitter + retry budget on the same seed', async ({ page }) => {
  await open(page);
  await setMode(page, 'beginner');
  await page.getByTestId('preset-retry-storm').click();
  await expect(page.getByTestId('brief')).toContainText('Retry storm');
  await setNum(page, 'f-duration', 60);

  // Baseline run.
  await playToEnd(page);
  expect(await page.evaluate(() => window.__sim.tick)).toBe(6000);
  await page.getByTestId('overlay-metrics').click(); // run-complete overlay: Check metrics opens Monitor
  await page.getByTestId('pin-baseline').click();
  await expect(page.getByTestId('compare')).toBeVisible();

  // Intervention: new run with backoff, jitter and a 10% retry budget on the client.
  await page.getByTestId('new-run').click();
  await page.waitForFunction(() => window.__sim.tick === 0);
  await page.getByTestId('tab-build').click();
  await setMode(page, 'advanced');
  await page.getByTestId('node-client').click();
  await page.getByTestId('f-client-backoff').selectOption('exponential');
  await page.getByTestId('f-client-jitter').selectOption('full');
  await setNum(page, 'f-client-budget', 10);
  await playToEnd(page);

  await page.getByTestId('overlay-metrics').click(); // run-complete overlay: Check metrics opens Monitor
  const goodput = page.getByTestId('delta-goodput');
  const errors = page.getByTestId('delta-5xx');
  const base2xx = Number(await goodput.getAttribute('data-baseline'));
  const cur2xx = Number(await goodput.getAttribute('data-current'));
  const base5xx = Number(await errors.getAttribute('data-baseline'));
  const cur5xx = Number(await errors.getAttribute('data-current'));
  expect(cur2xx).toBeGreaterThan(base2xx * 1.2);
  expect(cur5xx).toBeLessThan(base5xx * 0.5);

  // Every chart overlays the baseline; the diff lists exactly the retry settings that changed.
  await expect(page.getByTestId('chart-status')).toContainText('(baseline)');
  await expect(page.getByTestId('chart-latency')).toContainText('(baseline)');
  const diff = page.getByTestId('diff');
  await expect(diff).toContainText('nodes.client.client.policy.retry.backoff: "none" → "exponential"');
  await expect(diff).toContainText('nodes.client.client.policy.retry.jitter: "none" → "full"');
  await expect(diff).toContainText('nodes.client.client.policy.retry.budgetPct: 0 → 10');
  expect(await diff.locator('li').count()).toBe(3);
  await page.screenshot({ path: test.info().outputPath('e2e-3-compare.png'), fullPage: true });
});
