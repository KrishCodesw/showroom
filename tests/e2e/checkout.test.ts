import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE_URL = 'http://localhost:4321';
const CART_KEY = 'bath-studio.cart.v1';

/** Reads the WhatsApp number configured for the local dev server from `.env`. */
function configuredWhatsapp(): string {
  for (const file of ['.env', '.env.example']) {
    try {
      const text = readFileSync(join(process.cwd(), file), 'utf8');
      const match = /^STORE_WHATSAPP\s*=\s*"?([0-9+\s().-]+)"?\s*$/m.exec(text);
      if (match) {
        const digits = match[1]!.replace(/[^0-9]/g, '');
        if (/^\d{10,15}$/.test(digits)) return digits;
      }
    } catch {
      // Try the next file.
    }
  }
  throw new Error('STORE_WHATSAPP is not configured in .env or .env.example');
}

const STORE_WHATSAPP = configuredWhatsapp();

function formatPaise(paise: number): string {
  return `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

async function expectNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `horizontal overflow on ${label}`).toBeLessThanOrEqual(0);
}

interface AddedProduct {
  code: string;
  finish: string;
  variantId: number;
  pricePaise: number;
  imageUrl: string;
}

/** Adds the product on the current product page and returns its slot metadata. */
async function addProductFromPage(page: Page): Promise<AddedProduct> {
  const slot = page.locator('[data-cart-slot="product"]');
  const product: AddedProduct = {
    code: (await slot.getAttribute('data-code')) ?? '',
    finish: (await slot.getAttribute('data-finish')) ?? '',
    variantId: Number(await slot.getAttribute('data-variant-id')),
    pricePaise: Number(await slot.getAttribute('data-price-paise')),
    imageUrl: (await slot.getAttribute('data-image')) ?? '',
  };
  expect(product.code).toBeTruthy();
  expect(product.variantId).toBeGreaterThan(0);
  expect(product.pricePaise).toBeGreaterThan(0);
  await page.click('#add-to-cart');
  await expect(page.locator('#add-to-cart')).toBeHidden();
  return product;
}

async function fillCustomer(
  page: Page,
  values: Partial<Record<'name' | 'phone' | 'pin' | 'note' | 'gstin', string>> = {},
): Promise<void> {
  const data = {
    name: 'Asha Rao',
    phone: '98765 43210',
    pin: '560001',
    note: 'Call before dispatch',
    gstin: '29abcde1234f1z5',
    ...values,
  };
  await page.fill('#checkout-name', data.name);
  await page.fill('#checkout-phone', data.phone);
  await page.fill('#checkout-pin', data.pin);
  await page.fill('#checkout-note', data.note);
  await page.fill('#checkout-gstin', data.gstin);
}

/** Intercepts the final wa.me navigation so the test browser stays in control. */
async function interceptWhatsApp(page: Page): Promise<{ url: () => string }> {
  let captured = '';
  await page.route('https://wa.me/**', async (route) => {
    captured = route.request().url();
    await route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><html><body><h1>WhatsApp handoff</h1></body></html>',
    });
  });
  return { url: () => captured };
}

test.describe('Phase 4 checkout and order page', () => {
  test('validates, keeps the draft across reload, saves a real order, hands off to WhatsApp in the same tab, clears the cart and renders a private order page', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);

    await page.goto('/p/scuba-sc-1016-blm');
    await page.waitForLoadState('networkidle');
    const product = await addProductFromPage(page);

    // Add -> open mobile cart sheet -> Proceed to checkout.
    await page.locator('#cart-bar [data-cart-open]').click();
    await expect(page.locator('#cart-sheet')).toHaveAttribute('data-open', 'true');
    await page.locator('#cart-checkout').click();
    await expect(page).toHaveURL(/\/checkout$/);
    await page.waitForLoadState('networkidle');

    expect(product.code).toBe('SC-1016-BLM');
    await expect(page.locator('[data-checkout-line]')).toHaveCount(1);
    await expect(page.locator('[data-checkout-line]')).toContainText(product.code);
    await expect(page.locator('[data-checkout-line]')).toContainText(product.finish);
    await expect(page.locator('#checkout-total')).toHaveText(formatPaise(product.pricePaise));
    await expect(page.locator('#cart-bar')).toBeHidden();

    // Client validation: empty submit shows field errors and never calls the API.
    let orderRequests = 0;
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/orders') orderRequests += 1;
    });
    await page.click('#checkout-submit');
    await expect(page.locator('#error-name')).toBeVisible();
    await expect(page.locator('#error-name')).toHaveText('Enter your name.');
    await expect(page.locator('#error-phone')).toHaveText('Enter a 10-digit mobile number.');
    await expect(page.locator('#error-pin')).toHaveText('Enter a 6-digit PIN code.');
    await expect(page.locator('#checkout-form-error')).toContainText(
      'Check the highlighted fields and try again.',
    );
    await expect(page.locator('#checkout-name')).toHaveAttribute('aria-invalid', 'true');
    expect(orderRequests).toBe(0);

    await fillCustomer(page);
    await expect(page.locator('#checkout-form-error')).toBeHidden();

    // Cart and form draft survive a full refresh.
    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(page.locator('#checkout-name')).toHaveValue('Asha Rao');
    await expect(page.locator('#checkout-phone')).toHaveValue('98765 43210');
    await expect(page.locator('#checkout-pin')).toHaveValue('560001');
    await expect(page.locator('#checkout-note')).toHaveValue('Call before dispatch');
    await expect(page.locator('#checkout-gstin')).toHaveValue('29abcde1234f1z5');
    await expect(page.locator('[data-checkout-line]')).toHaveCount(1);
    await expect(page.locator('#checkout-total')).toHaveText(formatPaise(product.pricePaise));

    // Submit: real POST to /api/orders, then same-tab navigation to WhatsApp.
    const whatsapp = await interceptWhatsApp(page);
    const orderStatuses: number[] = [];
    page.on('response', (response) => {
      if (new URL(response.url()).pathname === '/api/orders') {
        orderStatuses.push(response.status());
      }
    });

    await page.click('#checkout-submit');
    await page.waitForURL(/^https:\/\/wa\.me\//, { timeout: 15_000 });
    expect(orderStatuses).toEqual([201]);
    const waUrl = whatsapp.url();
    expect(waUrl.startsWith(`https://wa.me/${STORE_WHATSAPP}?text=`)).toBe(true);

    const message = new URL(waUrl).searchParams.get('text') ?? '';
    const lines = message.split('\n');
    const orderLinkMatch = /^Order: (http:\/\/localhost:4321\/o\/([A-Za-z0-9_-]{43}))$/.exec(lines[0] ?? '');
    expect(orderLinkMatch, `first line was: ${lines[0]}`).not.toBeNull();
    const orderUrl = orderLinkMatch![1]!;
    const token = orderLinkMatch![2]!;
    const numberMatch = /^Order no\. (BS-\d{6}-[A-Z0-9]{4})$/.exec(lines[1] ?? '');
    expect(numberMatch, `second line was: ${lines[1]}`).not.toBeNull();
    const orderNumber = numberMatch![1]!;
    expect(lines[2]).toBe(`1. ${product.code} x1`);
    expect(lines[3]).toBe(`Total: ${formatPaise(product.pricePaise)}`);
    expect(lines[4]).toBe('Please confirm availability.');
    expect(lines).toHaveLength(5);
    expect(message.length).toBeLessThan(400);

    // Revisit the confirmation page: the one-time auto-open flag is consumed,
    // so it now stays put and shows the manual actions and message preview.
    await page.goto(`${BASE_URL}/checkout/confirmed`);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('#confirm-panel')).toBeVisible();
    await expect(page.locator('#confirm-number')).toHaveText(orderNumber);
    await expect(page.locator('#confirm-total')).toHaveText(formatPaise(product.pricePaise));
    await expect(page.locator('#confirm-count')).toHaveText('1 item');
    await expect(page.locator('#confirm-whatsapp')).toHaveAttribute('href', waUrl);
    await expect(page.locator('#confirm-order-link')).toHaveAttribute('href', orderUrl);
    await expect(page.locator('#confirm-message')).toHaveText(message);
    await expectNoHorizontalOverflow(page, 'confirmed 360');

    // Cart, draft and retry key are cleared only once the confirmation page was shown.
    const storage = await page.evaluate(() => ({
      cart: localStorage.getItem('bath-studio.cart.v1'),
      lastOrder: JSON.parse(localStorage.getItem('bath-studio.last-order.v1') ?? '{}'),
      draft: sessionStorage.getItem('bath-studio.checkout-draft.v1'),
      key: sessionStorage.getItem('bath-studio.checkout-key.v1'),
    }));
    expect(JSON.parse(storage.cart ?? '{"items":[1]}').items).toHaveLength(0);
    expect(storage.draft).toBeNull();
    expect(storage.key).toBeNull();
    expect(storage.lastOrder.autoOpen).toBe(false);
    expect(storage.lastOrder.pendingClear).toBe(false);

    await page.waitForTimeout(700);
    expect(page.url()).toBe(`${BASE_URL}/checkout/confirmed`);
    await page.screenshot({ path: 'reports/screenshots/phase4-confirmed-360.png', fullPage: false });

    await page.locator('#confirm-copy').click();
    await expect(page.locator('#confirm-status')).toContainText('Message copied');
    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    // Windows browsers may normalise clipboard line endings to CRLF.
    expect(clipboard.replace(/\r\n/g, '\n')).toBe(message);
    await expect(page.locator('#confirm-message')).toHaveText(message);

    // The private order page shows item photos, code, finish, quantity and price only.
    const orderResponse = await page.goto(orderUrl);
    expect(orderResponse?.status()).toBe(200);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('h1')).toHaveText(`Order ${orderNumber}`);
    await expect(page.locator('.order-status')).toHaveText('Order saved');
    const orderLine = page.locator('.order-line');
    await expect(orderLine).toHaveCount(1);
    await expect(orderLine).toContainText(product.code);
    await expect(orderLine).toContainText(product.finish);
    await expect(orderLine).toContainText(`1 × ${formatPaise(product.pricePaise)}`);
    await expect(orderLine).toContainText(formatPaise(product.pricePaise));
    await expect(orderLine.locator('img')).toHaveAttribute('src', product.imageUrl);
    await expect(page.locator('.order-summary .price')).toHaveText(formatPaise(product.pricePaise));

    const meta = await page.evaluate(() => ({
      robots: document.querySelector('meta[name="robots"]')?.getAttribute('content') ?? '',
      ogImage: document.querySelector('meta[property="og:image"]')?.getAttribute('content') ?? '',
      ogTitle: document.querySelector('meta[property="og:title"]')?.getAttribute('content') ?? '',
      canonical: document.querySelectorAll('link[rel="canonical"]').length,
      html: document.documentElement.outerHTML,
      cartButton: document.querySelectorAll('#cart-open, #cart-sheet, #cart-bar').length,
    }));
    expect(meta.robots).toBe('noindex, nofollow');
    expect(meta.canonical).toBe(0);
    expect(meta.ogImage).toBe(`${BASE_URL}${product.imageUrl}`);
    expect(meta.ogTitle).toBe(`Order ${orderNumber} · ${formatPaise(product.pricePaise)}`);
    expect(meta.cartButton).toBe(0);
    for (const secret of [
      'Asha Rao',
      '9876543210',
      '98765 43210',
      '560001',
      'Call before dispatch',
      '29ABCDE1234F1Z5',
      'customerName',
    ]) {
      expect(meta.html, `order page leaked customer detail: ${secret}`).not.toContain(secret);
    }

    const headers = await page.request.get(orderUrl);
    expect(headers.headers()['cache-control']).toBe('no-store');
    expect(headers.headers()['x-robots-tag']).toBe('noindex, nofollow');

    await expectNoHorizontalOverflow(page, 'order page 360');
    await page.screenshot({ path: 'reports/screenshots/phase4-order-360.png', fullPage: true });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.waitForTimeout(150);
    await expectNoHorizontalOverflow(page, 'order page 1280');
    await page.screenshot({ path: 'reports/screenshots/phase4-order-1280.png', fullPage: true });

    // Unknown tokens get a real 404 page with noindex.
    const missing = await page.goto(`${BASE_URL}/o/${token.slice(0, 20)}${'a'.repeat(23)}`);
    expect(missing?.status()).toBe(404);
    await expect(page.locator('h1')).toHaveText('Order not found');
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow');
  });

  test('price change on submit shows the updated price and asks to confirm before saving', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });

    await page.goto('/p/scuba-sc-1016-blm');
    await page.waitForLoadState('networkidle');
    const product = await addProductFromPage(page);

    // Simulate a stale cart price (client only knows an older price).
    const stalePrice = product.pricePaise - 100;
    await page.evaluate(
      ({ key, price }) => {
        const stored = JSON.parse(localStorage.getItem(key) ?? '{"items":[]}');
        stored.items[0].pricePaise = price;
        localStorage.setItem(key, JSON.stringify(stored));
      },
      { key: CART_KEY, price: stalePrice },
    );

    // The live check is unavailable, so the stale price stays on screen until
    // the server rejects it with the real current price.
    await page.route('**/api/catalogue/availability**', (route) =>
      route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"unavailable"}' }),
    );

    await page.goto('/checkout');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('#checkout-revalidate')).toContainText('Live prices could not be checked');
    await expect(page.locator('#checkout-total')).toHaveText(formatPaise(stalePrice));
    await fillCustomer(page);

    const whatsapp = await interceptWhatsApp(page);
    const orderStatuses: number[] = [];
    page.on('response', (response) => {
      if (new URL(response.url()).pathname === '/api/orders') {
        orderStatuses.push(response.status());
      }
    });

    await page.click('#checkout-submit');
    await expect(page.locator('#checkout-price-change')).toBeVisible();
    await expect(page.locator('#checkout-price-changes')).toContainText(product.code);
    await expect(page.locator('#checkout-price-changes')).toContainText(formatPaise(stalePrice));
    await expect(page.locator('#checkout-price-changes')).toContainText(formatPaise(product.pricePaise));
    await expect(page.locator('#checkout-submit')).toHaveText('Confirm updated prices and send order');
    await expect(page.locator('#checkout-submit')).toBeEnabled();
    await expect(page.locator('#checkout-total')).toHaveText(formatPaise(product.pricePaise));
    await expect(page.locator('#checkout-form-error')).toBeHidden();
    await page.waitForTimeout(250);
    await page.screenshot({ path: 'reports/screenshots/phase4-price-change-1280.png', fullPage: false });

    // The stale cart line was updated to the live price.
    const updated = await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key) ?? '{"items":[]}').items[0].pricePaise,
      CART_KEY,
    );
    expect(updated).toBe(product.pricePaise);
    expect(orderStatuses).toEqual([409]);

    // Confirming resubmits and saves exactly one order at the new price.
    await page.click('#checkout-submit');
    await page.waitForURL(/^https:\/\/wa\.me\//, { timeout: 15_000 });
    expect(orderStatuses).toEqual([409, 201]);
    const message = new URL(whatsapp.url()).searchParams.get('text') ?? '';
    expect(message).toContain(`Total: ${formatPaise(product.pricePaise)}`);
    expect(message).not.toContain(formatPaise(stalePrice));
  });

  test('shows clear states for unavailable items, rate limits, server errors and network failure without losing the cart', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 780 });

    await page.goto('/p/scuba-sc-1016-blm');
    await page.waitForLoadState('networkidle');
    const product = await addProductFromPage(page);
    await page.goto('/checkout');
    await page.waitForLoadState('networkidle');
    await fillCustomer(page);

    let mode: '429' | '500' | 'abort' | 'unavailable' | '400' = '429';
    await page.route('**/api/orders', async (route) => {
      if (mode === 'abort') return route.abort('failed');
      if (mode === '429') {
        return route.fulfill({
          status: 429,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'rate_limited', retryAfterSeconds: 125 }),
        });
      }
      if (mode === '500') {
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'order_save_failed' }),
        });
      }
      if (mode === '400') {
        return route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({
            error: 'invalid_input',
            issues: [{ path: 'customer.phone', message: 'Enter a 10-digit mobile number.' }],
          }),
        });
      }
      return route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: 'items_unavailable',
          items: [
            { variantId: product.variantId, code: product.code, title: 'SCUBA Small Basin Mixer', reason: 'unavailable' },
          ],
        }),
      });
    });

    // 429: wait time is explained and the submit button becomes available again.
    await page.click('#checkout-submit');
    await expect(page.locator('#checkout-form-error')).toBeVisible();
    await expect(page.locator('#checkout-form-error')).toContainText('Too many order attempts');
    await expect(page.locator('#checkout-form-error')).toContainText('Please wait 3 minutes');
    await expect(page.locator('#checkout-submit')).toBeEnabled();
    await expect(page.locator('[data-checkout-line]')).toHaveCount(1);

    // 500: cart is kept and the customer is told to retry.
    mode = '500';
    await page.click('#checkout-submit');
    await expect(page.locator('#checkout-form-error')).toContainText('We could not save your order');
    await expect(page.locator('#checkout-form-error')).toContainText('Your cart is still saved');
    await expect(page.locator('#checkout-submit')).toBeEnabled();
    await expect(page.locator('[data-checkout-line]')).toHaveCount(1);

    // Network failure: same clear message, and cart + form survive a refresh.
    mode = 'abort';
    await page.click('#checkout-submit');
    await expect(page.locator('#checkout-form-error')).toContainText('We could not save your order');
    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(page.locator('[data-checkout-line]')).toHaveCount(1);
    await expect(page.locator('#checkout-name')).toHaveValue('Asha Rao');
    await expect(page.locator('#checkout-phone')).toHaveValue('98765 43210');
    await expect(page.locator('#checkout-submit')).toBeEnabled();

    // Server-side validation mapping still highlights the offending field.
    mode = '400';
    await page.click('#checkout-submit');
    await expect(page.locator('#error-phone')).toBeVisible();
    await expect(page.locator('#error-phone')).toHaveText('Enter a 10-digit mobile number.');
    await expect(page.locator('#checkout-phone')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#checkout-submit')).toBeEnabled();
    // Typing clears the field error.
    await page.fill('#checkout-phone', '98765 43210');
    await expect(page.locator('#error-phone')).toBeHidden();

    // 409 unavailable: the line is marked, checkout is blocked and Remove clears it.
    mode = 'unavailable';
    await page.click('#checkout-submit');
    await expect(page.locator('#checkout-form-error')).toContainText('no longer available');
    await expect(page.locator('#checkout-form-error')).toContainText(product.code);
    await expect(page.locator('.checkout-line__warn')).toBeVisible();
    await expect(page.locator('#checkout-unavailable')).toBeVisible();
    await expect(page.locator('#checkout-submit')).toBeDisabled();
    await expect(page.locator('[data-checkout-remove]')).toBeVisible();
    await expect(page.locator('#checkout-form-error')).toBeFocused();
    await page.screenshot({ path: 'reports/screenshots/phase4-unavailable-360.png', fullPage: false });

    await page.click('[data-checkout-remove]');
    await expect(page.locator('[data-checkout-line]')).toHaveCount(0);
    await expect(page.locator('#checkout-empty')).toBeVisible();
    await expect(page.locator('#checkout-form-panel')).toBeHidden();
    await expect(page.locator('#checkout-total')).toHaveText('₹0');
    await expect(page.locator('#checkout-unavailable')).toBeHidden();
    const cart = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '{"items":[]}'), CART_KEY);
    expect(cart.items).toHaveLength(0);
  });

  test('empty checkout and confirmed page without a saved order show honest fallback states', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto('/checkout');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('#checkout-empty')).toBeVisible();
    await expect(page.locator('#checkout-empty')).toContainText('Your cart is empty');
    await expect(page.locator('#checkout-form-panel')).toBeHidden();
    await expect(page.locator('#checkout-lines')).toBeEmpty();
    await expectNoHorizontalOverflow(page, 'empty checkout 360');

    await page.goto('/checkout/confirmed');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('#confirm-missing')).toBeVisible();
    await expect(page.locator('#confirm-missing h1')).toHaveText('No recent order to show');
    await expect(page.locator('#confirm-panel')).toBeHidden();
    await expect(page.locator('#confirm-missing a[href="/checkout"]')).toBeVisible();
    await expectNoHorizontalOverflow(page, 'missing confirmation 360');
  });

  for (const width of [360, 768, 1280]) {
    test(`checkout page at ${width}px has no horizontal overflow and no sticky bar`, async ({ page }) => {
      const height = width === 360 ? 780 : width === 768 ? 1024 : 900;
      await page.setViewportSize({ width, height });
      await page.goto('/p/scuba-sc-1016-blm');
      await page.waitForLoadState('networkidle');
      await addProductFromPage(page);
      await page.goto('/checkout');
      await page.waitForLoadState('networkidle');
      await fillCustomer(page);
      await expect(page.locator('#checkout-submit')).toBeVisible();
      await expect(page.locator('#cart-bar')).toBeHidden();
      await expect(page.locator('#checkout-form-error')).toBeHidden();
      await expectNoHorizontalOverflow(page, `checkout ${width}`);
      await page.screenshot({ path: `reports/screenshots/phase4-checkout-${width}.png`, fullPage: true });
    });
  }

  test('signed-out admin pages redirect to the password login and admin APIs return 401', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const response = await page.goto('/admin');
    expect(response?.status()).toBe(200);
    await expect(page).toHaveURL(/\/admin\/login$/);
    await expect(page.locator('[data-admin-login]')).toBeVisible();
    await expect(page.locator('h1')).toHaveText('Sign in');
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow');
    await expect(page.locator('#admin-password')).toHaveAttribute('autocomplete', 'current-password');
    const loginSizing = await page.evaluate(() => {
      const input = document.getElementById('admin-password');
      const button = document.querySelector('[data-login-form] button');
      if (!input || !button) return null;
      return {
        fontSize: Number.parseFloat(getComputedStyle(input).fontSize),
        inputHeight: input.getBoundingClientRect().height,
        buttonHeight: button.getBoundingClientRect().height,
      };
    });
    expect(loginSizing).not.toBeNull();
    expect(loginSizing!.fontSize).toBeGreaterThanOrEqual(16);
    expect(loginSizing!.inputHeight).toBeGreaterThanOrEqual(44);
    expect(loginSizing!.buttonHeight).toBeGreaterThanOrEqual(44);

    const loginResponse = await page.request.get('/admin/login');
    expect(loginResponse.status()).toBe(200);
    expect(loginResponse.headers()['cache-control']).toBe('no-store');
    expect(loginResponse.headers()['x-robots-tag']).toBe('noindex, nofollow');
    await expectNoHorizontalOverflow(page, 'admin login 1280');
    await page.screenshot({
      path: 'reports/screenshots/phase4-admin-login-1280.png',
      fullPage: false,
    });

    const apiGet = await page.request.get('/api/admin/orders');
    expect(apiGet.status()).toBe(401);
    expect(apiGet.headers()['cache-control'] ?? '').not.toContain('public');
    expect(await apiGet.json()).toEqual({ error: 'unauthorized', reason: 'missing_session' });

    const apiPost = await page.request.post('/api/admin/orders/1/status', {
      data: { status: 'paid' },
      headers: { origin: BASE_URL },
    });
    expect(apiPost.status()).toBe(401);
    expect(await apiPost.json()).toEqual({ error: 'unauthorized', reason: 'missing_session' });

    await page.setViewportSize({ width: 360, height: 780 });
    await page.reload();
    await expect(page.locator('[data-admin-login]')).toBeVisible();
    await expectNoHorizontalOverflow(page, 'admin login 360');
    await page.screenshot({
      path: 'reports/screenshots/phase4-admin-login-360.png',
      fullPage: false,
    });
  });
});
