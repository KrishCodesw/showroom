import { test } from '@playwright/test';

const viewports = [
  { width: 360, height: 840, label: '360' },
  { width: 1280, height: 900, label: '1280' },
] as const;

const pages = [
  { path: '/', label: 'home' },
  { path: '/c/basins', label: 'category-basins' },
  { path: '/p/scuba-sc-9815-blm', label: 'product-sc-9815-blm' },
  { path: '/search?q=sc+1102', label: 'search' },
] as const;

test.describe('redesign verification', () => {
  for (const viewport of viewports) {
    for (const page of pages) {
      test(`captures ${page.label} at ${viewport.label}px`, async ({ page: browserPage }) => {
        await browserPage.setViewportSize({ width: viewport.width, height: viewport.height });
        await browserPage.goto(page.path);
        await browserPage.screenshot({
          path: `reports/screenshots/redesign-${page.label}-${viewport.label}.png`,
          fullPage: true,
        });
      });
    }
  }
});
