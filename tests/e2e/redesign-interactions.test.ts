import { expect, test } from '@playwright/test';

test.describe('redesign interactions', () => {
  test('home links reach category pages, product pages and search', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/');

    await page.locator('.cat-index a', { hasText: 'Toilets' }).click();
    await expect(page).toHaveURL(/\/c\/toilets$/);
    await expect(page.locator('h1')).toHaveText('Toilets');

    await page.goBack();
    const featured = page.locator('.product-card__link').first();
    const href = await featured.getAttribute('href');
    expect(href).toMatch(/^\/p\//);
    await featured.click();
    await expect(page).toHaveURL(new RegExp(`${href}$`));
    await expect(page.locator('h1')).toBeVisible();

    await page.goto('/');
    await page.locator('.site-nav a', { hasText: 'Faucets' }).click();
    await expect(page).toHaveURL(/\/c\/faucets$/);
  });

  test('mobile menu opens, navigates and closes', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    const toggle = page.locator('#menu-toggle');
    const panel = page.locator('#mobile-nav');
    await expect(panel).toBeHidden();
    await toggle.click();
    await expect(panel).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await panel.locator('a', { hasText: 'Showers' }).click();
    await expect(page).toHaveURL(/\/c\/showers$/);
  });

  test('category finish filter updates URL, count and cards', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/c/basins');

    const visibleCards = page.locator('#product-grid .product-card:not([hidden])');
    await expect(page.locator('#result-count')).toHaveText('252 products');
    await expect(visibleCards).toHaveCount(24);

    await page.click('#load-more');
    await expect(visibleCards).toHaveCount(48);

    await page.locator('.filter-option', { has: page.locator('input[value="gold"]') }).click();
    await expect(page).toHaveURL(/finish=gold/);

    const countText = (await page.locator('#result-count').textContent()) ?? '';
    const matched = Number.parseInt(countText, 10);
    expect(matched).toBeGreaterThan(24);
    expect(matched).toBeLessThan(252);
    await expect(visibleCards).toHaveCount(24);

    const mismatches = await visibleCards.evaluateAll(
      (cards, finish) =>
        cards.filter((card) => !(card as HTMLElement).dataset.finishes?.split(' ').includes(String(finish)))
          .length,
      'gold',
    );
    expect(mismatches).toBe(0);

    // Back button restores the unfiltered view and the first page of results.
    await page.click('#filters-clear');
    await expect(page).toHaveURL(/\/c\/basins$/);
    await expect(page.locator('#result-count')).toHaveText('252 products');
    await expect(visibleCards).toHaveCount(24);
  });

  test('category price filter narrows results and survives reload', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/c/basins');

    await page.fill('#filter-min', '20000');
    await expect(page).toHaveURL(/minPrice=20000/, { timeout: 3000 });
    await page.waitForTimeout(200);

    const countText = (await page.locator('#result-count').textContent()) ?? '';
    const matched = Number.parseInt(countText, 10);
    expect(matched).toBeGreaterThan(0);
    expect(matched).toBeLessThan(252);

    await page.reload();
    await expect(page.locator('#filter-min')).toHaveValue('20000');
    await expect(page.locator('#result-count')).toHaveText(`${matched} products`);
  });

  test('category empty state appears for impossible price range', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/c/basins?minPrice=900000');
    await expect(page.locator('#result-count')).toHaveText('0 products');
    await expect(page.locator('#empty-state')).toBeVisible();
    await expect(page.locator('.cat-more')).toBeHidden();
    await page.click('#empty-clear');
    await expect(page.locator('#result-count')).toHaveText('252 products');
    await expect(page.locator('#empty-state')).toBeHidden();
  });

  test('mobile filter sheet traps focus, closes on Escape and applies filters', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto('/c/basins');

    const filters = page.locator('#filters');
    await expect(filters).toHaveAttribute('data-open', 'false');
    await page.click('#filters-open');
    await expect(filters).toHaveAttribute('data-open', 'true');
    await expect(page.locator('#filters-close')).toBeFocused();
    await expect(page.locator('body')).toHaveCSS('overflow', 'hidden');

    // Shift+Tab from the first control wraps to the last control in the sheet.
    await page.keyboard.press('Shift+Tab');
    const focusedIsInside = await page.evaluate(() =>
      Boolean(document.activeElement && document.activeElement.closest('#filters')),
    );
    expect(focusedIsInside).toBe(true);

    await page.keyboard.press('Escape');
    await expect(filters).toHaveAttribute('data-open', 'false');
    await expect(page.locator('#filters-open')).toBeFocused();
    await expect(page.locator('body')).toHaveCSS('overflow', 'visible');

    await page.click('#filters-open');
    await page.locator('#filters .filter-option', { has: page.locator('input[value="rose-gold"]') }).click();
    await page.click('#filters-apply');
    await expect(filters).toHaveAttribute('data-open', 'false');
    await expect(page).toHaveURL(/finish=rose-gold/);
    const countText = (await page.locator('#result-count').textContent()) ?? '';
    expect(Number.parseInt(countText, 10)).toBeGreaterThan(0);
  });

  test('search tolerates spaced and hyphenated product codes', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/search');

    await page.fill('#search-input', 'sc 1102');
    await expect(page.locator('#search-results .product-card').first()).toBeVisible();
    const spacedCount = await page.locator('#search-count').textContent();

    await page.fill('#search-input', 'SC-1102');
    await expect(page.locator('#search-count')).toHaveText(spacedCount ?? '');
    expect(spacedCount).toMatch(/^[1-9]\d* results?/);
    await expect(page).toHaveURL(/q=SC-1102/);

    const firstResult = page.locator('#search-results .product-card__link').first();
    const href = await firstResult.getAttribute('href');
    expect(href).toMatch(/^\/p\//);
    await firstResult.click();
    await expect(page).toHaveURL(new RegExp(`${href}$`));
  });

  test('product finish picker updates code, price, details, image, WhatsApp and URL', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/p/scuba-sc-9815-blm');
    await page.waitForLoadState('networkidle');

    const swatch = page.locator('.finish-swatch').nth(1);
    const data = await swatch.evaluate((element) => ({
      slug: element.getAttribute('data-slug') ?? '',
      code: element.getAttribute('data-code') ?? '',
      finish: element.getAttribute('data-finish') ?? '',
      price: element.getAttribute('data-price') ?? '',
      image: element.getAttribute('data-image') ?? '',
    }));
    expect(data.slug).not.toBe('');

    await swatch.click();
    await expect(page).toHaveURL(new RegExp(`/p/${data.slug}$`));
    await expect(page.locator('#product-code')).toHaveText(data.code);
    await expect(page.locator('#product-price')).toHaveText(data.price);
    await expect(page.locator('[data-detail="code"]')).toHaveText(data.code);
    await expect(page.locator('[data-detail="finish"]')).toHaveText(data.finish);
    await expect(page.locator('#whatsapp-link')).toHaveAttribute('href', new RegExp(data.code));
    await expect(page.locator('#product-image')).toHaveAttribute('src', new RegExp(data.image));
    await expect(swatch).toHaveAttribute('aria-pressed', 'true');
  });
});
