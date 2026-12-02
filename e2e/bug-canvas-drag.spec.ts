import { expect, test, type Page } from '@playwright/test';
import { open } from './helpers';

// BUG: dragging a node could make the canvas look cleared ("the viewport vanishes").
// Reproduced with the Retry storm scenario and its leftmost node, Users. Causes, all fixed in Canvas.tsx:
//  1. Nodes blinked while a run played. Canvas rebuilds its node objects on every simulation frame
//     and did not pass back the sizes React Flow had measured, so React Flow hid every node
//     (visibility: hidden) until it re-measured it. A press that landed in that gap hit the
//     background instead of the node and panned the whole topology out of view.
//  2. React Flow auto-panned the viewport while a node was held near or past the canvas edge.
//  3. A node dropped past the canvas edge (over the Nodes palette, the header, the timeline or the
//     settings panel) stayed outside the visible area, hidden behind that panel.
//  4. Panning the background had no bounds, so the topology could be panned out of sight.
//
// Expected: nodes never blink, a node drag never pans the viewport, and after any drag the centre of
// every node is inside the visible canvas.

const ALL = ['api-1', 'api-2', 'client', 'db', 'lb'];
type Box = { x: number; y: number; width: number; height: number };

/** Ids of nodes whose centre lies inside the visible canvas. */
async function visibleNodeIds(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const pane = document.querySelector('[data-testid=canvas]')!.getBoundingClientRect();
    return [...document.querySelectorAll('.sim-node')]
      .filter((n) => {
        const b = n.getBoundingClientRect();
        const cx = b.left + b.width / 2;
        const cy = b.top + b.height / 2;
        return cx > pane.left && cx < pane.right && cy > pane.top && cy < pane.bottom;
      })
      .map((n) => n.getAttribute('data-testid')!.replace(/^node-/, ''))
      .sort();
  });
}

const viewport = (page: Page) => page.evaluate(() => (document.querySelector('.react-flow__viewport') as HTMLElement).style.transform);

async function setup(page: Page, playing: boolean) {
  await open(page);
  await page.getByTestId('preset-retry-storm').click();
  if (playing) {
    await page.getByTestId('speed').selectOption('5');
    await page.getByTestId('play-pause').click();
    await expect(page.getByTestId('locked-banner')).toBeVisible(); // the banner shifts the layout; measure after it
  }
  await expect(page.locator('.sim-node')).toHaveCount(5);
  expect(await visibleNodeIds(page)).toEqual(ALL);
}

/** Press on the Users node (checking the press lands on it), drag to a point and hold there. */
async function dragUsersTo(page: Page, to: (pane: Box) => { x: number; y: number }) {
  const title = (await page.getByTestId('node-client').locator('.sim-node-title').boundingBox())!;
  const from = { x: title.x + 24, y: title.y + title.height / 2 };
  const hit = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.react-flow__node[data-id=client]'), from);
  expect(hit, 'the press must land on the Users node').toBe(true);
  const target = to((await page.getByTestId('canvas').boundingBox())!);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 12 });
  for (let i = 0; i < 12; i++) { // hold for ~1.2 s with a hand's jitter, as a user deciding where to drop
    await page.mouse.move(target.x + (i % 2), target.y);
    await page.waitForTimeout(100);
  }
  await page.mouse.up();
}

const targets: Record<string, (p: Box) => { x: number; y: number }> = {
  'left, over the Nodes palette': (p) => ({ x: p.x - 120, y: p.y + p.height / 2 }),
  'up, over the header': (p) => ({ x: p.x + 200, y: p.y - 60 }),
  'down, over the timeline': (p) => ({ x: p.x + 200, y: p.y + p.height + 30 }),
  'right, over the settings panel': (p) => ({ x: p.x + p.width + 120, y: p.y + p.height / 2 }),
};

test('BUG nodes never blink (become hidden) while the run plays', async ({ page }) => {
  await setup(page, true);
  // Sample every animation frame for 1.5 s: no node may ever be hidden or let a press through.
  const hidden = await page.evaluate(async () => {
    const seen: string[] = [];
    const end = performance.now() + 1500;
    while (performance.now() < end) {
      for (const n of document.querySelectorAll<HTMLElement>('.react-flow__node')) {
        if (getComputedStyle(n).visibility === 'hidden') seen.push(n.dataset.id!);
      }
      await new Promise((r) => requestAnimationFrame(r));
    }
    return [...new Set(seen)];
  });
  expect(hidden).toEqual([]);
});

for (const playing of [false, true]) {
  for (const [name, to] of Object.entries(targets)) {
    test(`BUG dragging Users ${name}${playing ? ' while the run plays' : ''} keeps every node in view`, async ({ page }) => {
      await setup(page, playing);
      const vpBefore = await viewport(page);
      await dragUsersTo(page, to);
      await expect(page.locator('.sim-node')).toHaveCount(5); // nothing is deleted
      expect(await viewport(page), 'a node drag must not pan the viewport').toBe(vpBefore);
      expect(await visibleNodeIds(page)).toEqual(ALL);
    });
  }
}

test('BUG panning the canvas background far away does not lose the topology', async ({ page }) => {
  await setup(page, true);
  // A drag that starts on empty canvas and goes far down-right, over the timeline.
  const pane = (await page.getByTestId('canvas').boundingBox())!;
  const from = { x: pane.x + 40, y: pane.y + 40 };
  const empty = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.classList.contains('react-flow__pane'), from);
  expect(empty, 'the press must land on empty canvas').toBe(true);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(pane.x + pane.width - 20, pane.y + pane.height + 40, { steps: 15 });
  await page.mouse.up();
  await expect.poll(() => visibleNodeIds(page), { timeout: 3_000 }).toEqual(ALL);
});
