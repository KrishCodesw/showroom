import { expect, test } from '@playwright/test';

const viewports = [
  { width: 360, height: 780, label: '360' },
  { width: 390, height: 844, label: '390' },
  { width: 768, height: 1024, label: '768' },
  { width: 1280, height: 900, label: '1280' },
  { width: 1920, height: 1080, label: '1920' },
] as const;

const pages = [
  { path: '/', label: 'home' },
  { path: '/c/basins', label: 'category-basins' },
  { path: '/p/scuba-sc-9815-blm', label: 'product' },
  { path: '/search?q=sc+1102', label: 'search' },
  { path: '/no-such-page', label: '404' },
] as const;

test.describe('redesign screenshots', () => {
  for (const viewport of viewports) {
    for (const page of pages) {
      test(`${page.label} at ${viewport.label}`, async ({ page: browserPage }) => {
        await browserPage.setViewportSize({ width: viewport.width, height: viewport.height });
        await browserPage.goto(page.path);
        await browserPage.waitForLoadState('networkidle');
        const overflow = await browserPage.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, `horizontal overflow on ${page.path} at ${viewport.label}px`).toBeLessThanOrEqual(0);
        await browserPage.evaluate(() => {
          document.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
            img.loading = 'eager';
            img.decoding = 'sync';
          });
        });
        // Scroll through so lazy images load before the full-page capture.
        await browserPage.evaluate(async () => {
          await new Promise<void>((resolve) => {
            let y = 0;
            const step = () => {
              window.scrollBy(0, 700);
              y += 700;
              if (y < document.documentElement.scrollHeight) window.setTimeout(step, 40);
              else resolve();
            };
            step();
          });
        });
        await browserPage.evaluate(async () => {
          const images = Array.from(document.images);
          for (const img of images) {
            img.loading = 'eager';
            img.decoding = 'sync';
          }
          await Promise.all(
            images.map((img) =>
              img.complete
                ? img.decode().catch(() => undefined)
                : new Promise<void>((resolve) => {
                    img.addEventListener('load', () => resolve(), { once: true });
                    img.addEventListener('error', () => resolve(), { once: true });
                  }),
            ),
          );
        });
        await browserPage.waitForLoadState('networkidle');
        await browserPage.waitForTimeout(400);
        await browserPage.evaluate(() => window.scrollTo(0, 0));
        await browserPage.waitForTimeout(100);
        await browserPage.screenshot({
          path: `reports/screenshots/r2-${page.label}-${viewport.label}.png`,
          fullPage: true,
        });
      });
    }
  }

  test('product landscape 844x390', async ({ page: browserPage }) => {
    await browserPage.setViewportSize({ width: 844, height: 390 });
    await browserPage.goto('/p/scuba-sc-9815-blm');
    await browserPage.screenshot({ path: 'reports/screenshots/r2-product-landscape.png', fullPage: false });
  });

  test('category filters open at 360', async ({ page: browserPage }) => {
    await browserPage.setViewportSize({ width: 360, height: 780 });
    await browserPage.goto('/c/basins');
    await browserPage.click('#filters-open');
    await browserPage.waitForTimeout(400);
    await browserPage.screenshot({ path: 'reports/screenshots/r2-filters-sheet-360.png', fullPage: false });
  });

  test('category filtered state at 1280', async ({ page: browserPage }) => {
    await browserPage.setViewportSize({ width: 1280, height: 900 });
    await browserPage.goto('/c/basins?finish=black-matt');
    await browserPage.waitForTimeout(300);
    await browserPage.screenshot({ path: 'reports/screenshots/r2-category-filtered-1280.png', fullPage: false });
  });
});
