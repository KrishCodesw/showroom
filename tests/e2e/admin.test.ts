import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE_URL = 'http://localhost:4321';
const SESSION_COOKIE = 'bath_admin_session';
const TOGGLE_VARIANT_CODE = 'SC-1102-BRG';

/** Reads the local dev admin password from `.env` (git-ignored). */
function configuredAdminPassword(): string {
  const text = readFileSync(join(process.cwd(), '.env'), 'utf8');
  const match = /^ADMIN_PASSWORD\s*=\s*"?([^"\r\n]+)"?\s*$/m.exec(text);
  const password = match?.[1]?.trim() ?? '';
  if (password.length < 16) {
    throw new Error('Set ADMIN_PASSWORD (16+ characters) in .env to run admin e2e tests.');
  }
  return password;
}

const ADMIN_PASSWORD = configuredAdminPassword();

async function expectNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `horizontal overflow on ${label}`).toBeLessThanOrEqual(0);
}

test.describe('Phase 4 password admin', () => {
  test('signs in, reviews orders, updates status, searches and toggles availability, then signs out', async ({
    page,
    context,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1280, height: 900 });

    // Create one deterministic order so the admin list has a known row.
    await page.goto('/p/scuba-sc-1016-blm');
    await page.waitForLoadState('networkidle');
    const slot = page.locator('[data-cart-slot="product"]');
    const variantId = Number(await slot.getAttribute('data-variant-id'));
    const pricePaise = Number(await slot.getAttribute('data-price-paise'));
    const code = (await slot.getAttribute('data-code')) ?? '';
    expect(code).toBe('SC-1016-BLM');
    expect(variantId).toBeGreaterThan(0);
    expect(pricePaise).toBeGreaterThan(0);

    const create = await page.request.post('/api/orders', {
      headers: {
        'idempotency-key': `e2e-admin-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      },
      data: {
        items: [{ variantId, quantity: 1, expectedPricePaise: pricePaise }],
        customer: { name: 'Admin Flow Test', phone: '98765 43210', pin: '560001' },
      },
    });
    expect(create.status()).toBe(201);
    const created = (await create.json()) as { order: { number: string } };
    const orderNumber = created.order.number;

    // Signed-out admin API and page gate.
    const apiSignedOut = await page.request.get('/api/admin/orders');
    expect(apiSignedOut.status()).toBe(401);
    expect(await apiSignedOut.json()).toEqual({
      error: 'unauthorized',
      reason: 'missing_session',
    });

    const gate = await page.goto('/admin');
    expect(gate?.ok()).toBe(true);
    await expect(page).toHaveURL(`${BASE_URL}/admin/login`);
    await expect(page.locator('[data-admin-login]')).toBeVisible();

    // Wrong password: clear error, no session cookie, stays on login.
    await page.setViewportSize({ width: 360, height: 780 });
    await page.fill('#admin-password', 'wrong-admin-password-2026');
    await page.click('[data-login-form] button[type="submit"]');
    await expect(page.locator('[data-login-error]')).toHaveText('That password is not correct.');
    await expect(page).toHaveURL(`${BASE_URL}/admin/login`);
    expect((await context.cookies()).some((cookie) => cookie.name === SESSION_COOKIE)).toBe(false);
    await expectNoHorizontalOverflow(page, 'admin login error 360');
    await page.screenshot({
      path: 'reports/screenshots/phase4-admin-login-error-360.png',
      fullPage: false,
    });

    // Correct password signs in and sets a 24-hour strict session cookie.
    await page.fill('#admin-password', ADMIN_PASSWORD);
    await page.click('[data-login-form] button[type="submit"]');
    await expect(page).toHaveURL(`${BASE_URL}/admin`);
    await expect(page.locator('.admin__signout button')).toBeVisible();
    await expect(page.locator('h1')).toHaveText('Orders');

    const session = (await context.cookies()).find((cookie) => cookie.name === SESSION_COOKIE);
    expect(session).toBeDefined();
    expect(session).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: 'Strict',
      path: '/',
    });
    const nowSeconds = Math.floor(Date.now() / 1000);
    expect(session!.expires).toBeGreaterThan(nowSeconds + 86_000);
    expect(session!.expires).toBeLessThan(nowSeconds + 86_500);

    // Visiting login while signed in returns to the admin page.
    await page.goto('/admin/login');
    await expect(page).toHaveURL(`${BASE_URL}/admin`);

    // The newly created order is listed with its contact details.
    const article = page.locator(`[data-admin-order][data-order-number="${orderNumber}"]`);
    await expect(article).toBeVisible();
    await expect(article).toContainText('Admin Flow Test');
    await expect(article).toContainText('9876543210');
    await expect(article).toContainText('560001');
    await expect(article).toContainText(code);
    await expect(article.locator('a[href^="/o/"]')).toBeVisible();

    // Status changes save immediately and persist through the admin API.
    const statusSelect = article.locator('[data-status-select]');
    await expect(statusSelect).toHaveValue('new');
    await statusSelect.selectOption('contacted');
    await expect(article.locator('[data-status-feedback]')).toHaveText('Status saved.');
    await expect(statusSelect).toHaveValue('contacted');
    await expect(statusSelect).toHaveAttribute('data-current', 'contacted');

    const ordersResponse = await page.request.get('/api/admin/orders');
    expect(ordersResponse.status()).toBe(200);
    const ordersBody = (await ordersResponse.json()) as {
      orders: Array<{ orderNumber: string; status: string; customerName: string }>;
    };
    expect(ordersBody.orders.find((order) => order.orderNumber === orderNumber)).toMatchObject({
      status: 'contacted',
      customerName: 'Admin Flow Test',
    });

    // Search by product code and toggle availability, restoring the original state.
    await page.fill('#variant-search', TOGGLE_VARIANT_CODE);
    await page.click('#variant-search-form button[type="submit"]');
    const row = page.locator(`[data-variant-row][data-code="${TOGGLE_VARIANT_CODE}"]`);
    await expect(row).toHaveCount(1);
    await expect(row).toBeVisible();
    await expect(page.locator('#variant-search-status')).toContainText('1 variant found.');

    const toggleVariantId = Number(await row.getAttribute('data-variant-id'));
    expect(toggleVariantId).toBeGreaterThan(0);
    const readAvailability = async (): Promise<boolean> => {
      const response = await page.request.get(
        `/api/catalogue/availability?variantIds=${toggleVariantId}`,
      );
      expect(response.status()).toBe(200);
      const body = (await response.json()) as {
        variants: Array<{ id: number; available: boolean }>;
      };
      return body.variants[0]?.available === true;
    };

    const toggle = row.locator('[data-variant-toggle]');
    const toggleLabel = row.locator('[data-variant-toggle-label]');
    const initialChecked = (await toggle.getAttribute('aria-checked')) === 'true';
    expect(await readAvailability()).toBe(initialChecked);

    try {
      await toggle.click();
      const next = !initialChecked;
      await expect(toggle).toHaveAttribute('aria-checked', String(next));
      await expect(toggleLabel).toHaveText(next ? 'Available' : 'Unavailable');
      await expect(page.locator('#variant-action-status')).toContainText(
        next ? 'is available.' : 'is unavailable.',
      );
      expect(await readAvailability()).toBe(next);

      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-checked', String(initialChecked));
      await expect(toggleLabel).toHaveText(initialChecked ? 'Available' : 'Unavailable');
      expect(await readAvailability()).toBe(initialChecked);
    } finally {
      // Restore through the API if an assertion failed while switched.
      const current = await readAvailability().catch(() => null);
      if (current !== initialChecked) {
        await page.request.post(`/api/admin/variants/${toggleVariantId}/availability`, {
          headers: { origin: BASE_URL },
          data: { available: initialChecked },
        });
      }
    }

    // Responsive checks and screenshots of the signed-in admin page.
    for (const [width, height] of [
      [1280, 900],
      [768, 1024],
      [360, 780],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expectNoHorizontalOverflow(page, `admin orders ${width}`);
      await page.screenshot({
        path: `reports/screenshots/phase4-admin-${width}.png`,
        fullPage: width === 1280,
      });
    }

    // Sign out clears the cookie and closes the page and API again.
    await page.locator('.admin__signout button').click();
    await expect(page).toHaveURL(`${BASE_URL}/admin/login`);
    await expect(page.locator('[data-admin-login]')).toBeVisible();
    expect((await context.cookies()).some((cookie) => cookie.name === SESSION_COOKIE)).toBe(false);

    const afterLogout = await page.request.get('/api/admin/orders');
    expect(afterLogout.status()).toBe(401);
    expect(await afterLogout.json()).toEqual({
      error: 'unauthorized',
      reason: 'missing_session',
    });

    await page.goto('/admin');
    await expect(page).toHaveURL(`${BASE_URL}/admin/login`);
    await expect(page.locator('[data-admin-login]')).toBeVisible();
  });
});
