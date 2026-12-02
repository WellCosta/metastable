import { expect, type Page } from '@playwright/test';

declare global {
  interface Window {
    __sim: {
      tick: number;
      frontier: number;
      status: 'idle' | 'playing';
      nondeterministic: string | null;
      inputs: Array<{ tick: number; action: { type: string; target: string } }>;
      hash(): Promise<string>;
      waitIdle(): Promise<void>;
    };
  }
}

export async function open(page: Page, url = '/') {
  await page.goto(url);
  await page.waitForFunction(() => !!window.__sim);
}

export const tick = (page: Page) => page.evaluate(() => window.__sim.tick);
export const hash = (page: Page) => page.evaluate(() => window.__sim.hash());

/** Seek through the timeline scrubber and wait until the engine reports that tick. */
export async function seek(page: Page, t: number) {
  await page.getByTestId('scrubber').fill(String(t));
  await page.waitForFunction((x) => window.__sim.tick === x && window.__sim.status === 'idle', t);
}

async function startPlaying(page: Page, speed: string) {
  const before = await page.evaluate(() => window.__sim.tick);
  await page.getByTestId('speed').selectOption(speed);
  await page.getByTestId('play-pause').click(); // single play/pause button; it is never 'playing' here
  // The engine confirms with a frame: either it is playing or it has already advanced.
  await page.waitForFunction((b) => window.__sim.status === 'playing' || window.__sim.tick > b, before);
}

/**
 * Play at 100x until at least tick `t`, then pause. Waits on the engine, never on wall-clock sleeps.
 * (100x runs ~400 ticks per frame, so the pause lands close to `t` without overrunning the run.)
 */
export async function playUntil(page: Page, t: number) {
  await startPlaying(page, '100');
  await page.waitForFunction((x) => window.__sim.tick >= x || window.__sim.status === 'idle', t, { timeout: 120_000 });
  // The play/pause button only pauses while playing; the run may already have stopped on its own.
  await page.locator('[data-testid="play-pause"][data-state="playing"]').click({ timeout: 2_000 }).catch(() => undefined);
  await page.waitForFunction(() => window.__sim.status === 'idle');
}

/** Play at max speed to the end of the run. */
export async function playToEnd(page: Page) {
  await startPlaying(page, '0');
  await page.waitForFunction(() => window.__sim.status === 'idle' && window.__sim.tick > 0, null, { timeout: 150_000 });
}

/** Set the Beginner/Advanced switch (a single toggle) to the given mode. */
export async function setMode(page: Page, mode: 'beginner' | 'advanced') {
  const toggle = page.getByTestId('mode-toggle');
  if ((await toggle.getAttribute('data-mode')) !== mode) await toggle.click();
  await expect(toggle).toHaveAttribute('data-mode', mode);
}

export async function stat(page: Page, id: string): Promise<number> {
  return Number(await page.getByTestId(id).getAttribute('data-value'));
}

/** Drag from one node's output handle to another node's input handle. */
export async function connect(page: Page, from: string, to: string) {
  const a = await page.getByTestId(`handle-out-${from}`).boundingBox();
  const b = await page.getByTestId(`handle-in-${to}`).boundingBox();
  expect(a && b).toBeTruthy();
  await page.mouse.move(a!.x + a!.width / 2, a!.y + a!.height / 2);
  await page.mouse.down();
  await page.mouse.move((a!.x + b!.x) / 2, (a!.y + b!.y) / 2, { steps: 5 });
  await page.mouse.move(b!.x + b!.width / 2, b!.y + b!.height / 2, { steps: 5 });
  await page.mouse.up();
}

export async function setNum(page: Page, testId: string, v: number) {
  const el = page.getByTestId(testId);
  await el.fill(String(v));
  await expect(el).toHaveValue(String(v));
}
