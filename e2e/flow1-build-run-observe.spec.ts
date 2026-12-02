import { expect, test } from '@playwright/test';
import { connect, open, playUntil, setMode, setNum, stat } from './helpers';

// E2E-1: build, run and observe (beginner mode).
// Covers FR-1 nodes, FR-2 edges, FR-3 traffic, FR-4 live chaos, FR-6 run controls, FR-7 Monitor.
test('E2E-1 build a topology, run it, slow the database and observe the failure', async ({ page }) => {
  await open(page);
  await setMode(page, 'beginner');
  await page.getByTestId('preset-empty').click();

  // Build: drag nodes from the palette onto the canvas.
  const canvas = page.getByTestId('canvas');
  const drops: Array<[string, number, number]> = [
    ['client', 100, 260], ['lb', 300, 260], ['service', 520, 130], ['service', 520, 390], ['database', 740, 260],
  ];
  for (const [kind, x, y] of drops) {
    await page.getByTestId(`palette-${kind}`).dragTo(canvas, { targetPosition: { x, y } });
  }
  for (const id of ['client-1', 'lb-1', 'service-1', 'service-2', 'database-1']) await expect(page.getByTestId(`node-${id}`)).toBeVisible();

  // Connect them: client -> lb -> services -> database.
  await connect(page, 'client-1', 'lb-1');
  await connect(page, 'lb-1', 'service-1');
  await connect(page, 'lb-1', 'service-2');
  await connect(page, 'service-1', 'database-1');
  await connect(page, 'service-2', 'database-1');
  await expect(page.locator('.react-flow__edge')).toHaveCount(5);

  // Configure: traffic wave, payload size, cores and memory, database pool.
  await page.getByTestId('node-client-1').click();
  await page.getByTestId('f-wave').selectOption('steady');
  await setNum(page, 'f-rps', 300);
  await page.getByTestId('f-payload').selectOption('medium');
  for (const id of ['service-1', 'service-2']) {
    await page.getByTestId(`node-${id}`).click();
    await page.getByTestId('f-size').selectOption('custom');
    await setNum(page, 'f-cores', 2);
    await setNum(page, 'f-memory', 2048);
  }
  await page.getByTestId('node-database-1').click();
  await setNum(page, 'f-pool', 10);
  await setNum(page, 'f-read', 10);

  // Run for 10 virtual seconds: healthy traffic.
  await playUntil(page, 1000);
  await expect(page.getByTestId('locked-banner')).toBeVisible();
  await expect(page.getByTestId('node-client-1')).toContainText(/[1-9]\d* req\/s/);
  await expect(page.getByTestId('node-service-1')).toContainText(/[1-9]\d* \/ \d+ req\/s/);
  await page.getByTestId('tab-monitor').click();
  const ok1 = await stat(page, 'stat-2xx');
  expect(ok1).toBeGreaterThan(2000);
  expect(await stat(page, 'stat-5xx')).toBe(0);

  // Slow the database with a live chaos toggle, then keep running.
  await page.getByTestId('tab-build').click();
  await page.getByTestId('node-database-1').click();
  await page.getByTestId('chaos-slow').click();
  await expect(page.getByTestId('input-count')).toContainText('1 live action');
  await playUntil(page, 2500);

  await page.getByTestId('tab-monitor').click();
  await expect(page.getByTestId('chart-status')).toBeVisible();
  expect(await stat(page, 'stat-5xx')).toBeGreaterThan(100);
  expect(await stat(page, 'stat-peak-queue')).toBeGreaterThan(50);
  const statuses = await page.locator('[data-testid^=node-row-]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-status')));
  expect(statuses.some((s) => s === 'overloaded' || s === 'crashed')).toBe(true);

  // Request log and per-request hop timeline.
  await expect(page.getByTestId('log-row').first()).toBeVisible();
  await page.getByTestId('log-status').selectOption('errors');
  await expect(page.getByTestId('log-row').first()).toBeVisible();
  await page.getByTestId('log-row').first().click();
  await expect(page.getByTestId('hop-timeline')).toBeVisible();
  expect(await page.getByTestId('hop').count()).toBeGreaterThan(2);
  await page.screenshot({ path: test.info().outputPath('e2e-1-monitor.png'), fullPage: true });
});
