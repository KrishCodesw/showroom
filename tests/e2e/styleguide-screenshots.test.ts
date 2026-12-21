import { test, expect } from '@playwright/test';

const viewports = [
  { width: 360, height: 840, label: '360' },
  { width: 768, height: 960, label: '768' },
  { width: 1280, height: 900, label: '1280' },
] as const;

test.describe('styleguide screenshots', () => {
  for (const viewport of viewports) {
    test(`captures styleguide at ${viewport.label}px`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto('/styleguide');
      await expect(page).toHaveTitle(/Design system/);
      await page.screenshot({
        path: `reports/screenshots/styleguide-${viewport.label}.png`,
        fullPage: true,
      });
    });
  }
});
