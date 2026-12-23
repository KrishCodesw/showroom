import { describe, expect, it } from 'vitest';
import {
  GSTIN_PATTERN,
  hasLetter,
  isGstin,
  isIndianMobile,
  isIndianPin,
  normalizeGstin,
  normalizeName,
  normalizePhone,
  normalizePin,
  validateCustomer,
} from '../../src/lib/contact';
import {
  createOrderInputSchema,
  generateOrderNumber,
  orderItemCount,
  orderTotalPaise,
  publicImagePath,
  randomToken,
  summariseOrder,
} from '../../src/lib/orders';
import {
  buildOrderWhatsappMessage,
  buildProductEnquiryMessage,
  buildProductEnquiryUrl,
  buildWhatsappUrl,
} from '../../src/lib/whatsapp';
import { ORDER_STATUSES } from '../../src/lib/db/schema';
import { ORDER_STATUS_LABELS } from '../../src/lib/orders';
import { formatPaise } from '../../src/lib/money';

describe('contact normalisation and customer validation', () => {
  it('normalises Indian mobile numbers from +91, leading 0 and spaced forms', () => {
    expect(normalizePhone('+91 98765 43210')).toBe('9876543210');
    expect(normalizePhone('098765-43210')).toBe('9876543210');
    expect(normalizePhone('9876543210')).toBe('9876543210');
    expect(normalizePhone('98765 43210')).toBe('9876543210');
    expect(isIndianMobile('+91 88765 43210')).toBe(true);
    expect(isIndianMobile('5876543210')).toBe(false);
    expect(isIndianMobile('98765')).toBe(false);
  });

  it('normalises names, PIN codes and GSTINs', () => {
    expect(normalizeName('  Asha   Rao  ')).toBe('Asha Rao');
    expect(normalizePin('560 001')).toBe('560001');
    expect(isIndianPin('560001')).toBe(true);
    expect(isIndianPin('060001')).toBe(false);
    expect(isIndianPin('56000')).toBe(false);
    expect(normalizeGstin(' 29abcde 1234f1z5 ')).toBe('29ABCDE1234F1Z5');
    expect(GSTIN_PATTERN.test('29ABCDE1234F1Z5')).toBe(true);
    expect(isGstin('29ABCDE1234F1Z')).toBe(false);
    expect(hasLetter('Asha')).toBe(true);
    expect(hasLetter('12345')).toBe(false);
  });

  it('validates a complete customer and strips optional blanks', () => {
    const result = validateCustomer({
      name: '  Asha   Rao ',
      phone: '+91 98765 43210',
      pin: '560001',
      note: '  Call before delivery  ',
      gstin: ' 29abcde1234f1z5 ',
    });
    expect(result).toEqual({
      ok: true,
      errors: {},
      value: {
        name: 'Asha Rao',
        phone: '9876543210',
        pin: '560001',
        note: 'Call before delivery',
        gstin: '29ABCDE1234F1Z5',
      },
    });

    const minimal = validateCustomer({ name: 'Asha', phone: '9876543210', pin: '560001', note: '  ', gstin: '' });
    expect(minimal).toEqual({
      ok: true,
      errors: {},
      value: { name: 'Asha', phone: '9876543210', pin: '560001' },
    });
  });

  it('reports field-specific errors', () => {
    const result = validateCustomer({
      name: '123',
      phone: '12345',
      pin: '000000',
      note: 'x'.repeat(501),
      gstin: 'not-a-gstin',
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toEqual({
      name: 'Enter your name.',
      phone: 'Enter a 10-digit mobile number.',
      pin: 'Enter a 6-digit PIN code.',
      note: 'Keep the note under 500 characters.',
      gstin: 'Enter a 15-character GSTIN or leave it blank.',
    });
  });
});

describe('order input schemas', () => {
  const validInput = {
    items: [{ variantId: 1, quantity: 2, expectedPricePaise: 150000 }],
    customer: {
      name: 'Asha Rao',
      phone: '+91 98765 43210',
      pin: '560001',
      note: '',
      gstin: '',
    },
  };

  it('accepts and normalises a valid payload', () => {
    const parsed = createOrderInputSchema.safeParse(validInput);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.customer).toEqual({
      name: 'Asha Rao',
      phone: '9876543210',
      pin: '560001',
      note: undefined,
      gstin: undefined,
    });
    expect(parsed.data.items[0]).toEqual({ variantId: 1, quantity: 2, expectedPricePaise: 150000 });
  });

  it('rejects empty carts, duplicate variants, bad quantities and bad prices', () => {
    expect(createOrderInputSchema.safeParse({ ...validInput, items: [] }).success).toBe(false);
    expect(
      createOrderInputSchema.safeParse({
        ...validInput,
        items: [validInput.items[0], validInput.items[0]],
      }).success,
    ).toBe(false);
    expect(
      createOrderInputSchema.safeParse({
        ...validInput,
        items: [{ variantId: 1, quantity: 0, expectedPricePaise: 150000 }],
      }).success,
    ).toBe(false);
    expect(
      createOrderInputSchema.safeParse({
        ...validInput,
        items: [{ variantId: 1, quantity: 100, expectedPricePaise: 150000 }],
      }).success,
    ).toBe(false);
    expect(
      createOrderInputSchema.safeParse({
        ...validInput,
        items: [{ variantId: 1, quantity: 1, expectedPricePaise: 0 }],
      }).success,
    ).toBe(false);
    expect(
      createOrderInputSchema.safeParse({
        ...validInput,
        items: [{ variantId: 1, quantity: 1, expectedPricePaise: 12.5 }],
      }).success,
    ).toBe(false);
  });
});

describe('order identifiers and totals', () => {
  it('builds order numbers and long random URL-safe tokens', () => {
    const number = generateOrderNumber(new Date('2026-12-23T10:20:30Z'));
    expect(number).toMatch(/^BS-261223-[A-HJ-NP-Z2-9]{4}$/);

    const token = randomToken(32);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken(32)).not.toBe(token);
  });

  it('derives the public image path from the product code and image key extension', () => {
    expect(publicImagePath('SC-4033-BG', 'products/scuba/sc-4033-bg/hash.jpg')).toBe(
      '/images/products/sc-4033-bg.jpg',
    );
    expect(publicImagePath('SC 4033 / BG', 'products/scuba/x/hash.PNG')).toBe(
      '/images/products/sc-4033-bg.png',
    );
    expect(publicImagePath('SC-1', null)).toBeNull();
    expect(publicImagePath('SC-1', '')).toBeNull();
  });

  it('sums line totals, item counts and order summaries in paise', () => {
    const lines = [
      { variantId: 1, quantity: 2, unitPricePaise: 150000 },
      { variantId: 2, quantity: 1, unitPricePaise: 49900 },
    ];
    expect(orderTotalPaise(lines)).toBe(349900);
    expect(orderItemCount(lines)).toBe(3);
    expect(summariseOrder('BS-261223-ABCD', 349900, 3)).toBe('Order BS-261223-ABCD · 3 items · ₹3,499');
    expect(summariseOrder('BS-261223-ABCD', 100000, 1)).toBe('Order BS-261223-ABCD · 1 item · ₹1,000');
  });

  it('labels every order status', () => {
    expect(Object.keys(ORDER_STATUS_LABELS).sort()).toEqual([...ORDER_STATUSES].sort());
    expect(ORDER_STATUS_LABELS.new).toBe('Order saved');
  });
});

describe('WhatsApp messages', () => {
  it('builds a product enquiry with store, title, code and link', () => {
    const message = buildProductEnquiryMessage({
      storeName: 'Bath Studio',
      title: 'Basin Mixer',
      code: 'SC-1016',
      url: 'https://store.test/p/scuba-sc-1016-blm',
    });
    expect(message).toBe(
      'Hello Bath Studio, please check availability for Basin Mixer (code SC-1016).\nhttps://store.test/p/scuba-sc-1016-blm',
    );
    const url = buildProductEnquiryUrl('+91 99999 99999', {
      storeName: 'Bath Studio',
      title: 'Basin Mixer',
      code: 'SC-1016',
      url: 'https://store.test/p/scuba-sc-1016-blm',
    });
    expect(url).toMatch(/^https:\/\/wa\.me\/919999999999\?text=/);
    const text = new URL(url).searchParams.get('text');
    expect(text).toBe(message);
  });

  it('puts the order link first, then number, codes, total and availability request', () => {
    const message = buildOrderWhatsappMessage({
      orderUrl: 'https://store.test/o/token-abcdefghijklmnop',
      orderNumber: 'BS-261223-7K2M',
      lines: [
        { code: 'SC-1001', quantity: 2 },
        { code: 'SC-1002', quantity: 1 },
      ],
      totalPaise: 349900,
    });
    const lines = message.split('\n');
    expect(lines[0]).toBe('Order: https://store.test/o/token-abcdefghijklmnop');
    expect(lines[1]).toBe('Order no. BS-261223-7K2M');
    expect(lines[2]).toBe('1. SC-1001 x2');
    expect(lines[3]).toBe('2. SC-1002 x1');
    expect(lines[4]).toBe('Total: ₹3,499');
    expect(lines[5]).toBe('Please confirm availability.');
    expect(lines).toHaveLength(6);

    const url = buildWhatsappUrl('919876543210', message);
    expect(url.startsWith('https://wa.me/919876543210?text=')).toBe(true);
    expect(new URL(url).searchParams.get('text')).toBe(message);
  });

  it('keeps long carts short by listing five items and +N more', () => {
    const lines = Array.from({ length: 8 }, (_, index) => ({
      code: `SC-900${index + 1}`,
      quantity: 1,
    }));
    const message = buildOrderWhatsappMessage({
      orderUrl: 'https://store.test/o/token-abcdefghijklmnop',
      orderNumber: 'BS-261223-7K2M',
      lines,
      totalPaise: 1234500,
    });
    expect(message.split('\n')).toEqual([
      'Order: https://store.test/o/token-abcdefghijklmnop',
      'Order no. BS-261223-7K2M',
      '1. SC-9001 x1',
      '2. SC-9002 x1',
      '3. SC-9003 x1',
      '4. SC-9004 x1',
      '5. SC-9005 x1',
      '+3 more',
      'Total: ₹12,345',
      'Please confirm availability.',
    ]);
    expect(message).not.toContain('SC-9006');
    expect(message).not.toContain('SC-9008');
    expect(message.length).toBeLessThan(400);
  });

  it('formats paise with Indian grouping', () => {
    expect(formatPaise(150000)).toBe('₹1,500');
    expect(formatPaise(12345678)).toBe('₹1,23,456.78');
    expect(formatPaise(100)).toBe('₹1');
  });
});
