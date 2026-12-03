import { expect, test } from '@playwright/test';
import { open, tick } from './helpers';

const REPO = 'https://github.com/WellCosta/metastable';

test('header GitHub icon links to the repo and opens in a new tab safely', async ({ page }) => {
  await open(page);
  const link = page.getByTestId('github-link');
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', REPO);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', /noopener/);
});

test('Help menu links out, and About shows the version, links to the repo and closes with Escape', async ({ page }) => {
  await open(page);
  await page.getByTestId('menu-help').click();
  const expected: Array<[string, string]> = [
    ['help-source', REPO],
    ['help-issues', `${REPO}/issues/new`],
    ['help-discussions', `${REPO}/discussions`],
    ['help-releases', `${REPO}/releases`],
    ['help-security', `${REPO}/security/policy`],
  ];
  for (const [id, href] of expected) {
    await expect(page.getByTestId(id)).toHaveAttribute('href', href);
    await expect(page.getByTestId(id)).toHaveAttribute('target', '_blank');
  }

  await page.getByTestId('help-about').click();
  await expect(page.getByTestId('about-dialog')).toBeVisible();
  await expect(page.getByTestId('about-version')).toContainText(/Version \d+\.\d+\.\d+/);
  await expect(page.getByTestId('about-star')).toHaveAttribute('href', REPO);

  // Space must not start a run while the dialog is open (it is the play/pause shortcut).
  await page.keyboard.press('Space');
  await page.waitForTimeout(400);
  expect(await tick(page)).toBe(0);

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('about-dialog')).toHaveCount(0);
});

test('link previews: Open Graph tags use absolute URLs and the image is served', async ({ page, request }) => {
  await open(page);
  const og = (p: string) => page.locator(`meta[property="${p}"]`).getAttribute('content');
  expect(await og('og:title')).toContain('Metastable');
  expect(await og('og:image')).toMatch(/^https:\/\/wellcosta\.github\.io\/metastable\/social-preview\.png$/);
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute('content', 'summary_large_image');
  // The image file itself is shipped with the app (the test build serves it from the site root).
  const res = await request.get('/social-preview.png');
  expect(res.ok()).toBe(true);
  expect(res.headers()['content-type']).toContain('image/png');
});
