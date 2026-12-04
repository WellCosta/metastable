import { expect, test } from '@playwright/test';
import { hash, open, playUntil, seek, setMode, tick } from './helpers';

const GOOD_SCRIPT = `function onRequest(ctx, req) {
  ctx.state.seen = (ctx.state.seen || 0) + 1;
  if (ctx.random() < 0.02) {
    ctx.state.shed = (ctx.state.shed || 0) + 1;
    return { reject: 503 };
  }
}`;

const BAD_SCRIPT = `let n = 0; // state outside ctx.state: breaks replay
function onRequest(ctx, req) {
  n++;
  if (n % 7 === 0) return { reject: 503 };
}`;

async function setScript(page: import('@playwright/test').Page, code: string) {
  const editor = page.getByTestId('script-editor').locator('.cm-content');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Delete');
  await editor.fill(code);
  await expect(editor).toContainText(code.split('\n')[0]);
}

// E2E-2: time travel and determinism (advanced mode).
// Covers FR-4 live chaos as input, FR-5 scripting, FR-6 stepping, FR-10 share links, determinism contract.
test('E2E-2 stepping, scrubbing and share links reproduce the exact same state', async ({ page, context }) => {
  await open(page);
  await page.getByTestId('preset-retry-storm').click();
  await setMode(page, 'advanced');

  // A script that uses ctx.state and ctx.random() on API service 1.
  await page.getByTestId('side-scripts').click();
  await page.getByTestId('add-script').click();
  await page.getByTestId('script-node').selectOption('api-1');
  await setScript(page, GOOD_SCRIPT);

  // Run, then fire a live chaos action at exactly tick 1000.
  await playUntil(page, 1000);
  await seek(page, 1000);
  await page.getByTestId('node-api-2').click();
  await page.getByTestId('chaos-kill').click();
  await expect(page.getByTestId('input-count')).toContainText('1 live action');

  const T = 1800;
  await seek(page, T);
  const h = await hash(page);
  await expect(page.getByTestId('script-state')).toContainText('seen');

  // -1 then +1 tick returns to the identical state.
  await page.getByTestId('step-back').click();
  await page.waitForFunction((x) => window.__sim.tick === x, T - 1);
  await page.getByTestId('step-fwd').click();
  await page.waitForFunction((x) => window.__sim.tick === x, T);
  expect(await hash(page)).toBe(h);

  // Scrub to 0 and replay to T.
  await seek(page, 0);
  expect(await tick(page)).toBe(0);
  await seek(page, T);
  expect(await hash(page)).toBe(h);

  // The chaos action replays at the same tick: node is up at 999 and down at 1001.
  const inputs = await page.evaluate(() => window.__sim.inputs);
  expect(inputs).toHaveLength(1);
  expect(inputs[0].tick).toBe(1000);
  await seek(page, 999);
  await expect(page.getByTestId('node-api-2')).not.toHaveAttribute('data-status', 'crashed');
  await seek(page, 1001);
  await expect(page.getByTestId('node-api-2')).toHaveAttribute('data-status', 'crashed');
  await seek(page, T);
  expect(await hash(page)).toBe(h);
  await expect(page.getByTestId('nondeterministic')).toHaveCount(0);

  // Reopen from the share link in a fresh tab and replay to T.
  await page.getByTestId('menu-share').click();
  await page.getByTestId('share').click();
  await expect(page).toHaveURL(/#s=/);
  const url = page.url();
  const page2 = await context.newPage();
  await open(page2, url);
  // Scripts from a shared link stay off until the user enables them.
  await page2.getByTestId('enable-scripts').click();
  await page2.waitForFunction(() => window.__sim.tick === 0);
  await seek(page2, T);
  expect(await hash(page2)).toBe(h);
  expect((await page2.evaluate(() => window.__sim.inputs))[0].tick).toBe(1000);
  await page2.close();

  // A script that keeps state in a closure is flagged as non-deterministic.
  await page.getByTestId('new-run').click();
  await page.waitForFunction(() => window.__sim.tick === 0);
  await page.getByTestId('side-scripts').click();
  await setScript(page, BAD_SCRIPT);
  await seek(page, 1200);
  await seek(page, 400);
  await seek(page, 1200);
  await expect(page.getByTestId('nondeterministic')).toBeVisible();
  await expect(page.getByTestId('nondeterministic')).toContainText('Script 1');
  await page.screenshot({ path: test.info().outputPath('e2e-2-nondeterministic.png') });
});
