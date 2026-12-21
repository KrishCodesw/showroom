import { test, expect } from '@playwright/test';

const viewports = [
  { width: 360, height: 840, label: '360' },
  { width: 768, height: 960, label: '768' },
  { width: 1280, height: 900, label: '1280' },
] as const;

const pages = [
  { path: '/', label: 'home' },
  { path: '/c/basins', label: 'category-basins' },
  { path: '/c/faucets', label: 'category-faucets' },
  { path: '/p/scuba-sc-9815-blm', label: 'product-sc-9815-blm' },
  { path: '/search?q=sc+1102', label: 'search' },
] as const;

test.describe('catalogue screenshots', () => {
  for (const viewport of viewports) {
    for (const page of pages) {
      test(`captures ${page.label} at ${viewport.label}px`, async ({ page: browserPage }) => {
        await browserPage.setViewportSize({ width: viewport.width, height: viewport.height });
        await browserPage.goto(page.path);
        await expect(browserPage).toHaveTitle(/Bath Studio|Search|Basins|Faucets|SCUBA/);
        await browserPage.screenshot({
          path: `reports/screenshots/phase3-${page.label}-${viewport.label}.png`,
          fullPage: true,
        });
      });
    }
  }
});
