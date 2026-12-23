import { expect, test, type Page } from '@playwright/test';

async function expectNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `horizontal overflow on ${label}`).toBeLessThanOrEqual(0);
}

function rupeesToPaise(text: string): number {
  const value = Number.parseFloat(text.replace(/[^\d.]/g, ''));
  return Math.round(value * 100);
}

function formatPaise(paise: number): string {
  const rupees = paise / 100;
  return `₹${rupees.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

test.describe('Phase 4 cart', () => {
  test('mobile card add turns into a stepper, persists on reload and the sticky bar never covers content', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto('/c/basins');
    await page.waitForLoadState('networkidle');

    const bar = page.locator('#cart-bar');
    await expect(bar).toBeHidden();

    const card = page.locator('#product-grid .product-card:not([hidden])').first();
    const slot = card.locator('[data-cart-slot]');
    const priceText = (await card.locator('[data-slot-price]').textContent()) ?? '';
    const pricePaise = rupeesToPaise(priceText);
    const code = await slot.getAttribute('data-code');
    expect(code).toBeTruthy();
    const variantId = await slot.getAttribute('data-variant-id');

    // One tap on the card adds it; the button becomes a stepper.
    await card.locator('[data-cart-add]').click();
    await expect(card.locator('[data-cart-add]')).toBeHidden();
    await expect(card.locator('[data-cart-stepper]')).toBeVisible();
    await expect(card.locator('[data-cart-qty]')).toHaveText('1');

    // Sticky bar shows count and total on phones.
    await expect(bar).toBeVisible();
    await expect(page.locator('#cart-bar-count')).toHaveText('1 item');
    await expect(page.locator('#cart-bar-total')).toHaveText(formatPaise(pricePaise));
    await expect(page.locator('#cart-open [data-cart-count]')).toHaveText('1');
    await expect(page.locator('body')).toHaveClass(/has-cart-bar/);
    const bodyPadding = await page.evaluate(() =>
      Number.parseFloat(getComputedStyle(document.body).paddingBottom),
    );
    expect(bodyPadding).toBeGreaterThanOrEqual(56);

    // Stepper inside the card updates quantity, bar and badge without replacing the button.
    await card.locator('[data-cart-inc]').click();
    await expect(card.locator('[data-cart-qty]')).toHaveText('2');
    await expect(page.locator('#cart-bar-count')).toHaveText('2 items');
    await expect(page.locator('#cart-bar-total')).toHaveText(formatPaise(pricePaise * 2));
    await expect(page.locator('#cart-open [data-cart-count]')).toHaveText('2');

    // Persists across a full reload, including the stepper state on the card.
    await page.reload();
    await page.waitForLoadState('networkidle');
    const sameCard = page.locator(`#product-grid .product-card [data-cart-slot][data-variant-id="${variantId}"]`).first();
    await expect(sameCard.locator('[data-cart-stepper]')).toBeVisible();
    await expect(sameCard.locator('[data-cart-qty]')).toHaveText('2');
    await expect(bar).toBeVisible();
    await expect(page.locator('#cart-bar-total')).toHaveText(formatPaise(pricePaise * 2));

    // At the bottom of the page the footer content sits above the fixed bar.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(300);
    const footerBox = await page.locator('.site-footer__inner').boundingBox();
    const barBox = await bar.boundingBox();
    expect(footerBox).not.toBeNull();
    expect(barBox).not.toBeNull();
    expect(footerBox!.y + footerBox!.height).toBeLessThanOrEqual(barBox!.y + 1);

    // A live API check confirms the server agrees this variant is orderable.
    const live = await page.request.get(
      `/api/catalogue/availability?variantIds=${encodeURIComponent(String(variantId))}`,
    );
    expect(live.ok()).toBe(true);
    const liveBody = (await live.json()) as {
      variants: Array<{ id: number; found: boolean; available: boolean; effectivePricePaise: number }>;
    };
    expect(liveBody.variants[0]).toMatchObject({
      found: true,
      available: true,
      effectivePricePaise: pricePaise,
    });

    await expectNoHorizontalOverflow(page, 'category 360 with cart');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(200);
    await page.screenshot({ path: 'reports/screenshots/phase4-cart-bar-360.png', fullPage: false });
  });

  test('mobile cart bottom sheet traps focus, locks scroll, closes on Escape/backdrop and restores focus', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto('/c/basins');
    await page.waitForLoadState('networkidle');

    const cards = page.locator('#product-grid .product-card:not([hidden])');
    const firstSlot = cards.nth(0).locator('[data-cart-slot]');
    const secondSlot = cards.nth(1).locator('[data-cart-slot]');
    const firstPriceText = (await cards.nth(0).locator('[data-slot-price]').textContent()) ?? '';
    const secondPriceText = (await cards.nth(1).locator('[data-slot-price]').textContent()) ?? '';
    const firstPrice = rupeesToPaise(firstPriceText);
    const secondPrice = rupeesToPaise(secondPriceText);

    await cards.nth(0).locator('[data-cart-add]').click();
    await cards.nth(1).locator('[data-cart-add]').click();
    await expect(page.locator('#cart-bar-count')).toHaveText('2 items');

    const sheet = page.locator('#cart-sheet');
    const barButton = page.locator('#cart-bar [data-cart-open]');
    await expect(sheet).toHaveAttribute('data-open', 'false');
    await barButton.click();
    await expect(sheet).toHaveAttribute('data-open', 'true');
    await expect(page.locator('#cart-close')).toBeFocused();
    await expect(page.locator('body')).toHaveCSS('overflow', 'hidden');
    await expect(page.locator('#cart-backdrop')).toBeVisible();

    // On phones it is a bottom sheet anchored to the bottom edge.
    const sheetBox = await sheet.boundingBox();
    expect(sheetBox).not.toBeNull();
    expect(sheetBox!.y + sheetBox!.height).toBeGreaterThanOrEqual(778);
    expect(sheetBox!.width).toBe(360);
    expect(sheetBox!.y).toBeGreaterThan(120);

    // Focus stays inside the sheet while tabbing in both directions.
    await page.keyboard.press('Shift+Tab');
    expect(
      await page.evaluate(() => Boolean(document.activeElement?.closest('#cart-sheet'))),
    ).toBe(true);
    await page.keyboard.press('Tab');
    expect(
      await page.evaluate(() => Boolean(document.activeElement?.closest('#cart-sheet'))),
    ).toBe(true);

    await page.waitForTimeout(350);
    await page.screenshot({ path: 'reports/screenshots/phase4-cart-360.png', fullPage: false });

    // Escape closes it and returns focus to the button that opened it.
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveAttribute('data-open', 'false');
    await expect(barButton).toBeFocused();
    await expect(page.locator('body')).toHaveCSS('overflow', 'visible');
    await page.waitForTimeout(320);
    await expect(page.locator('#cart-backdrop')).toBeHidden();

    // Backdrop click also closes it.
    await barButton.click();
    await expect(sheet).toHaveAttribute('data-open', 'true');
    await page.waitForTimeout(300);
    await page.locator('#cart-backdrop').click({ position: { x: 10, y: 10 } });
    await expect(sheet).toHaveAttribute('data-open', 'false');
    await page.waitForTimeout(320);
    await expect(page.locator('#cart-backdrop')).toBeHidden();

    // Sheet lines reflect both added products and the subtotal.
    await page.locator('#cart-open').click();
    await expect(sheet).toHaveAttribute('data-open', 'true');
    await expect(page.locator('#cart-lines [data-cart-line]')).toHaveCount(2);
    await expect(page.locator('#cart-subtotal')).toHaveText(formatPaise(firstPrice + secondPrice));
    const firstCode = await firstSlot.getAttribute('data-code');
    await expect(sheet.locator('[data-cart-line]').first()).toContainText(firstCode ?? '');
    const secondCode = await secondSlot.getAttribute('data-code');
    await expect(sheet.locator('[data-cart-line]').nth(1)).toContainText(secondCode ?? '');

    // Quantity controls inside the sheet update subtotal and the card stepper.
    await page.locator('#cart-lines [data-cart-line]').first().locator('[data-cart-inc]').click();
    await expect(page.locator('#cart-lines [data-cart-line]').first().locator('.stepper__value')).toHaveText('2');
    await expect(page.locator('#cart-subtotal')).toHaveText(formatPaise(firstPrice * 2 + secondPrice));
    await expect(page.locator('#cart-title-count')).toHaveText('(3)');

    // Checkout link navigates to /checkout.
    await page.locator('#cart-checkout').click();
    await expect(page).toHaveURL(/\/checkout$/);
  });

  test('desktop cart opens as a right-hand drawer with line controls and empty state', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/c/faucets');
    await page.waitForLoadState('networkidle');

    // The phone sticky bar is hidden on desktop; the header cart button opens the drawer.
    await expect(page.locator('#cart-bar')).toBeHidden();
    const cards = page.locator('#product-grid .product-card:not([hidden])');
    await cards.nth(0).locator('[data-cart-add]').click();
    await cards.nth(1).locator('[data-cart-add]').click();
    await expect(page.locator('#cart-open [data-cart-count]')).toHaveText('2');

    const sheet = page.locator('#cart-sheet');
    const openButton = page.locator('#cart-open');
    await openButton.click();
    await expect(sheet).toHaveAttribute('data-open', 'true');
    await expect(page.locator('#cart-close')).toBeFocused();
    await page.waitForTimeout(320);

    const box = await sheet.boundingBox();
    expect(box).not.toBeNull();
    // Drawer hugs the right edge, full viewport height, narrower than the page.
    expect(box!.x).toBeGreaterThan(760);
    expect(box!.width).toBeLessThanOrEqual(480);
    expect(Math.round(box!.x + box!.width)).toBe(1280);
    expect(box!.y).toBe(0);
    expect(box!.height).toBe(900);
    await expect(page.locator('#cart-backdrop')).toBeVisible();
    await page.screenshot({ path: 'reports/screenshots/phase4-cart-drawer-1280.png', fullPage: false });

    // Drawer controls: decrease removes a single-quantity line, then remove empties the cart.
    const lines = page.locator('#cart-lines [data-cart-line]');
    await expect(lines).toHaveCount(2);
    await lines.first().locator('[data-cart-dec]').click();
    await expect(lines).toHaveCount(1);
    await expect(page.locator('#cart-empty')).toBeHidden();

    await lines.first().locator('[data-cart-remove]').click();
    await expect(lines).toHaveCount(0);
    await expect(page.locator('#cart-empty')).toBeVisible();
    await expect(page.locator('#cart-foot')).toBeHidden();
    await expect(page.locator('#cart-open [data-cart-count]')).toBeHidden();
    await expect(page.locator('#cart-bar')).toBeHidden();
    await expect(page.locator('.product-card [data-cart-stepper]:visible')).toHaveCount(0);

    // Escape closes and focus returns to the header cart button.
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveAttribute('data-open', 'false');
    await expect(openButton).toBeFocused();

    // Keyboard: Tab from the last focusable control wraps back into the dialog.
    await cards.nth(0).locator('[data-cart-add]').click();
    await openButton.click();
    await expect(sheet).toHaveAttribute('data-open', 'true');
    await page.locator('#cart-checkout').focus();
    await page.keyboard.press('Tab');
    expect(
      await page.evaluate(() => Boolean(document.activeElement?.closest('#cart-sheet'))),
    ).toBe(true);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveAttribute('data-open', 'false');
  });

  test('product page quantity picker, add to cart and finish switch stay in sync', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/p/scuba-sc-9815-blm');
    await page.waitForLoadState('networkidle');

    // Choose quantity 3 before adding.
    await page.click('#qty-plus');
    await page.click('#qty-plus');
    await expect(page.locator('#qty')).toHaveValue('3');
    await page.click('#add-to-cart');

    const slot = page.locator('[data-cart-slot="product"]');
    const firstVariantId = Number(await slot.getAttribute('data-variant-id'));
    const firstCode = (await page.locator('#product-code').textContent()) ?? '';
    await expect(page.locator('#add-to-cart')).toBeHidden();
    await expect(slot.locator('[data-cart-stepper]')).toBeVisible();
    await expect(slot.locator('[data-cart-qty]')).toHaveText('3');
    await expect(page.locator('#product-qty')).toBeHidden();
    await expect(page.locator('#product-incart')).toBeVisible();
    await expect(page.locator('#cart-open [data-cart-count]')).toHaveText('3');

    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('bath-studio.cart.v1') ?? '{}'));
    expect(stored.items).toHaveLength(1);
    expect(stored.items[0]).toMatchObject({ variantId: firstVariantId, quantity: 3, code: firstCode });
    await expectNoHorizontalOverflow(page, 'product after add');

    // Switching finish updates the product page and the slot to the other variant.
    const swatch = page.locator('.finish-swatch').nth(1);
    const other = await swatch.evaluate((element) => ({
      slug: element.getAttribute('data-slug') ?? '',
      code: element.getAttribute('data-code') ?? '',
      price: element.getAttribute('data-price') ?? '',
      pricePaise: Number.parseInt(element.getAttribute('data-price-paise') ?? '', 10),
      variantId: Number.parseInt(element.getAttribute('data-variant-id') ?? '', 10),
      finish: element.getAttribute('data-finish') ?? '',
    }));
    expect(other.variantId).toBeGreaterThan(0);
    expect(other.variantId).not.toBe(firstVariantId);
    await swatch.click();

    await expect(page).toHaveURL(new RegExp(`/p/${other.slug}$`));
    await expect(page.locator('#product-code')).toHaveText(other.code);
    await expect(page.locator('#product-price')).toHaveText(other.price);
    await expect(slot).toHaveAttribute('data-variant-id', String(other.variantId));
    await expect(slot).toHaveAttribute('data-price-paise', String(other.pricePaise));
    // The newly selected finish is not in the cart yet, so Add is back.
    await expect(page.locator('#add-to-cart')).toBeVisible();
    await expect(page.locator('#product-qty')).toBeVisible();
    await expect(page.locator('#cart-open [data-cart-count]')).toHaveText('3');

    // Adding the second finish keeps both lines.
    await page.locator('#qty').fill('1');
    await page.locator('#qty').dispatchEvent('change');
    await page.click('#add-to-cart');
    await expect(page.locator('#cart-open [data-cart-count]')).toHaveText('4');
    await expect(slot.locator('[data-cart-stepper]')).toBeVisible();
    await expect(slot.locator('[data-cart-qty]')).toHaveText('1');

    const storedBoth = await page.evaluate(() => JSON.parse(localStorage.getItem('bath-studio.cart.v1') ?? '{}'));
    expect(storedBoth.items).toHaveLength(2);
    expect(storedBoth.items.map((item: { quantity: number }) => item.quantity)).toEqual([3, 1]);

    // Reload keeps the finish URL and both cart lines.
    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveURL(new RegExp(`/p/${other.slug}$`));
    await expect(page.locator('#product-code')).toHaveText(other.code);
    await expect(page.locator('#cart-open [data-cart-count]')).toHaveText('4');
    await expect(page.locator('[data-cart-slot="product"] [data-cart-qty]')).toHaveText('1');
  });

  test('visible catalogue cards revalidate live price and availability', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/c/basins');
    await page.waitForLoadState('networkidle');

    const firstCard = page.locator('#product-grid .product-card:not([hidden])').first();
    const slot = firstCard.locator('[data-cart-slot]');
    const variantId = Number(await slot.getAttribute('data-variant-id'));
    const originalPrice = Number(await slot.getAttribute('data-price-paise'));
    const newPrice = originalPrice + 12300;

    // Only the live availability response is stubbed here; server math is
    // covered by the real-API check above and the D1 tests. Reload with the
    // stub in place so the very first visible-card flush receives it.
    await page.route('**/api/catalogue/availability**', async (route) => {
      const url = new URL(route.request().url());
      const ids = (url.searchParams.get('variantIds') ?? '')
        .split(',')
        .map((value) => Number.parseInt(value.trim(), 10))
        .filter((value) => Number.isInteger(value) && value > 0);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          variants: ids.map((id) => ({
            id,
            found: true,
            published: true,
            mrpPaise: id === variantId ? newPrice : null,
            sellingPricePaise: id === variantId ? newPrice : null,
            effectivePricePaise: id === variantId ? newPrice : null,
            available: id !== variantId,
          })),
        }),
      });
    });

    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(slot).toHaveAttribute('data-available', 'false', { timeout: 5000 });
    await expect(firstCard.locator('[data-cart-add]')).toBeHidden();
    await expect(firstCard.locator('[data-cart-check]')).toBeVisible();
    await expect(firstCard.locator('[data-slot-price]')).toHaveText(formatPaise(newPrice));
    await expect(firstCard.locator('[data-cart-check]')).toHaveAttribute('href', /wa\.me\/.*SC-/);
    // Other cards were not affected by the target variant's state.
    const secondCard = page.locator('#product-grid .product-card:not([hidden])').nth(1);
    await expect(secondCard.locator('[data-cart-add]')).toBeVisible();
  });

  test('cart sheet fits 768px and does not overflow horizontally', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto('/c/showers');
    await page.waitForLoadState('networkidle');
    const card = page.locator('#product-grid .product-card:not([hidden])').first();
    await card.locator('[data-cart-add]').click();
    // At tablet width the sticky phone bar gives way to the header cart button.
    await expect(page.locator('#cart-bar')).toBeHidden();
    await page.locator('#cart-open').click();
    await expect(page.locator('#cart-sheet')).toHaveAttribute('data-open', 'true');
    await page.waitForTimeout(320);
    await expectNoHorizontalOverflow(page, 'cart sheet 768');
    await page.screenshot({ path: 'reports/screenshots/phase4-cart-768.png', fullPage: false });
  });
});
