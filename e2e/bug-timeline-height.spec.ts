import { expect, test, type Page } from '@playwright/test';
import { dump as dumpYaml } from 'js-yaml';
import { presetById } from '../src/engine/presets';
import { open } from './helpers';

// BUG: after importing a YAML file, the playback bar at the bottom becomes very tall (hundreds of
// pixels of empty space) and the canvas shrinks. Pressing Play snaps it back to its normal height.
//
// Cause: `.app` is a CSS grid with four fixed rows (header, banner, main, timeline). With no banner
// on screen there are only three children, so the timeline lands in the stretchy `1fr` row meant
// for the main area. The built-in presets hide this because their long "About" text in the left
// panel makes the main area tall; an imported scenario has no About text. Play shows the
// "run in progress" banner, which restores four children and the intended layout.
//
// Expected: the timeline keeps the same compact height whether or not a run is in progress.
// Fixed by always rendering the banner container and pinning each part to a named grid area
// (App.tsx, styles.css); this is the regression test.

const timelineHeight = async (page: Page) => (await page.getByTestId('timeline').boundingBox())!.height;

test('BUG importing a YAML file must not stretch the playback bar', async ({ page }) => {
  await open(page);
  const normal = await timelineHeight(page);
  expect(normal).toBeLessThan(80);

  // Import a scenario through File > Open file… (any scenario that is not a built-in preset).
  const scenario = presetById('cache-stampede')!.build();
  scenario.name = 'Imported scenario';
  await page.getByTestId('menu-file').click();
  await page.getByTestId('file-open').locator('input[type=file]').setInputFiles({
    name: 'imported.yaml',
    mimeType: 'text/yaml',
    buffer: (globalThis as any).Buffer.from(dumpYaml(scenario)), // Node's Buffer; the project has no @types/node
  });
  await expect(page.getByTestId('toast')).toContainText('Imported imported.yaml');
  await expect(page.locator('.scenario-name')).toHaveText('Imported scenario');

  // The playback bar should still be compact. With the bug it filled the leftover height of the window.
  expect(await timelineHeight(page)).toBeCloseTo(normal, 0);
});
