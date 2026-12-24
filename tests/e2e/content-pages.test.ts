import { expect, test } from '@playwright/test';

const contentPages = [
  {
    path: '/about',
    label: 'about',
    title: 'About Us',
    heading: 'A fittings catalogue built for specifying.',
    draft: false,
  },
  { path: '/faqs', label: 'faqs', title: 'FAQs', heading: 'Frequently asked questions', draft: false },
  { path: '/contact', label: 'contact', title: 'Contact Us', heading: 'Contact Us', draft: false },
  { path: '/policies', label: 'policies', title: 'Policies', heading: 'Policies', draft: false },
  {
    path: '/privacy-policy',
    label: 'privacy-policy',
    title: 'Privacy Policy',
    heading: 'Privacy Policy',
    draft: true,
  },
  {
    path: '/terms',
    label: 'terms',
    title: 'Terms & Conditions',
    heading: 'Terms & Conditions',
    draft: true,
  },
  {
    path: '/shipping-policy',
    label: 'shipping-policy',
    title: 'Shipping Policy',
    heading: 'Shipping Policy',
    draft: true,
  },
  {
    path: '/refund-policy',
    label: 'refund-policy',
    title: 'Refund & Returns Policy',
    heading: 'Refund & Returns Policy',
    draft: true,
  },
] as const;

test.describe('footer and content pages', () => {
  test('footer carries the site links, policies and contact details', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/');

    const footer = page.locator('.site-footer');
    const expectedLinks: Record<string, string> = {
      Home: '/',
      'About Us': '/about',
      FAQs: '/faqs',
      'Contact Us': '/contact',
      Policies: '/policies',
      'Privacy Policy': '/privacy-policy',
      'Terms & Conditions': '/terms',
      'Shipping Policy': '/shipping-policy',
      'Refund & Returns Policy': '/refund-policy',
    };

    for (const [label, href] of Object.entries(expectedLinks)) {
      const link = footer.locator(`a`, { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) });
      await expect(link, `footer link ${label}`).toHaveAttribute('href', href);
    }

    await expect(footer.locator('a', { hasText: 'contact@bathkart.in' })).toHaveAttribute(
      'href',
      'mailto:contact@bathkart.in',
    );
    await expect(footer.locator('a', { hasText: '+91 7700998513' })).toHaveAttribute(
      'href',
      'tel:+917700998513',
    );
    await expect(footer).toContainText('Mon-Fri, 11:00 am - 5:00 pm');
    await expect(footer).toContainText(
      '3rd floor, 1266, Road No.3, Motial Nagar No.1 Goregaon (w), Mumbai-400062',
    );
    await expect(footer).not.toContainText('Blog');
    await expect(footer).not.toContainText('private sales');
  });

  test('footer links navigate to working pages', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto('/');
    const footer = page.locator('.site-footer');

    await footer.getByRole('link', { name: 'About Us', exact: true }).click();
    await expect(page).toHaveURL(/\/about$/);
    await expect(page.locator('h1')).toHaveText('A fittings catalogue built for specifying.');

    await footer.getByRole('link', { name: 'FAQs', exact: true }).click();
    await expect(page).toHaveURL(/\/faqs$/);

    await footer.getByRole('link', { name: 'Contact Us', exact: true }).click();
    await expect(page).toHaveURL(/\/contact$/);

    await footer.getByRole('link', { name: 'Refund & Returns Policy', exact: true }).click();
    await expect(page).toHaveURL(/\/refund-policy$/);
  });

  test('contact page shows all contact methods', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/contact');

    await expect(page.locator('h1')).toHaveText('Contact Us');
    await expect(page.locator('main a[href="mailto:contact@bathkart.in"]').first()).toBeVisible();
    await expect(page.locator('main a[href="tel:+917700998513"]').first()).toBeVisible();
    await expect(page.locator('main a[href^="https://wa.me/"]').first()).toBeVisible();
    await expect(page.locator('main')).toContainText('contact@bathkart.in');
    await expect(page.locator('main')).toContainText('+91 7700998513');
    await expect(page.locator('main')).toContainText('Mon-Fri, 11:00 am - 5:00 pm');
    await expect(page.locator('main')).toContainText(
      '3rd floor, 1266, Road No.3, Motial Nagar No.1 Goregaon (w), Mumbai-400062',
    );
  });

  test('faq answers expand on tap', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto('/faqs');
    const first = page.locator('.faq details').first();
    expect(await first.evaluate((element) => element.hasAttribute('open'))).toBe(false);
    await first.locator('summary').click();
    await expect(first).toHaveAttribute('open', '');
    await expect(first.locator('.faq__answer')).toBeVisible();
    await expect(first.locator('.faq__answer')).toContainText('Send order on WhatsApp');
  });

  test('inline links keep readable spaces around them', async ({ page }) => {
    await page.goto('/contact');
    await expect(page.locator('.contact-note')).toContainText(
      'You can also search the catalogue by code or read the FAQs.',
    );

    await page.goto('/privacy-policy');
    await expect(page.locator('.content-page__body')).toContainText(
      'contact us on WhatsApp, by email at contact@bathkart.in, or by phone on +91 7700998513.',
    );
    await expect(page.locator('.content-page__body')).toContainText('Effective date: To confirm.');

    await page.goto('/terms');
    await expect(page.locator('.content-page__body')).toContainText(
      'See the Shipping Policy and Refund & Returns Policy for those parts of the order.',
    );
    await expect(page.locator('.content-page__body')).toContainText(
      'by phone on +91 7700998513. Our address is 3rd floor, 1266,',
    );
    await expect(page.locator('.content-page__body')).toContainText('Effective date: To confirm.');

    await page.goto('/shipping-policy');
    await expect(page.locator('.content-page__body')).toContainText(
      'Shipping questions can go to WhatsApp, by email at contact@bathkart.in, or by phone on +91 7700998513.',
    );

    await page.goto('/refund-policy');
    await expect(page.locator('.content-page__body')).toContainText(
      'Refund timeline after an approved return or cancellation: To confirm.',
    );
    await expect(page.locator('.content-page__body')).toContainText(
      'by email at contact@bathkart.in, or by phone on +91 7700998513.',
    );
  });

  test('policies hub links to every policy page', async ({ page }) => {
    await page.goto('/policies');
    const hrefs = await page.locator('.link-index a').evaluateAll((links) =>
      links.map((link) => link.getAttribute('href')),
    );
    expect(hrefs).toEqual(['/privacy-policy', '/terms', '/shipping-policy', '/refund-policy']);
  });

  for (const contentPage of contentPages) {
    test(`${contentPage.label} responds, keeps its layout and shows draft markers`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 360, height: 780 });
      const response = await page.goto(contentPage.path);
      expect(response?.status()).toBe(200);
      await expect(page).toHaveTitle(`${contentPage.title} — Bath Studio`);
      await expect(page.locator('h1')).toHaveText(contentPage.heading);
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        'href',
        `http://localhost:4321${contentPage.path}`,
      );

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `horizontal overflow on ${contentPage.path} at 360px`).toBeLessThanOrEqual(0);

      if (contentPage.draft) {
        await expect(page.locator('.content-page__draft')).toBeVisible();
        await expect(page.locator('.content-page__draft .tbc')).toHaveText('To confirm');
        await expect(page.locator('.content-page__body .tbc').first()).toBeVisible();
      }
    });
  }
});

const viewports = [
  { width: 360, height: 840, label: '360' },
  { width: 768, height: 960, label: '768' },
  { width: 1280, height: 900, label: '1280' },
] as const;

test.describe('content page screenshots', () => {
  for (const viewport of viewports) {
    for (const contentPage of contentPages) {
      test(`${contentPage.label} at ${viewport.label}`, async ({ page }) => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await page.goto(contentPage.path);
        await page.waitForLoadState('networkidle');
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
        await page.screenshot({
          path: `reports/screenshots/phase5-${contentPage.label}-${viewport.label}.png`,
          fullPage: true,
        });
      });
    }
  }
});
