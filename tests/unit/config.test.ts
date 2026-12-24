import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SERVER_CONFIG,
  normalizeWhatsappNumber,
  parseConfig,
  telHref,
  toPublicConfig,
} from '../../src/lib/config';

describe('config', () => {
  it('uses safe defaults when nothing is supplied', () => {
    const config = parseConfig({});
    expect(config).toEqual(DEFAULT_SERVER_CONFIG);
  });

  it('reads store values and normalizes the WhatsApp number to digits', () => {
    const config = parseConfig({
      STORE_NAME: '  Example Store  ',
      STORE_WHATSAPP: '+91 98765-43210',
      STORE_REPLY_HOURS: 'Mon-Sat, 10am-6pm',
      STORE_EMAIL: '  hello@example.com  ',
      STORE_PHONE: ' +91 98765 43210 ',
      STORE_ADDRESS: '  12 Test Road, Mumbai  ',
      PUBLIC_SITE_URL: 'https://example.com/',
      ENVIRONMENT: 'staging',
      ORDER_RATE_LIMIT_MAX: '5',
      ORDER_RATE_LIMIT_WINDOW_SECONDS: '300',
      ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
      ACCESS_AUD: 'aud-tag',
    });
    expect(config).toEqual({
      storeName: 'Example Store',
      storeWhatsapp: '919876543210',
      storeReplyHours: 'Mon-Sat, 10am-6pm',
      storeEmail: 'hello@example.com',
      storePhone: '+91 98765 43210',
      storeAddress: '12 Test Road, Mumbai',
      siteUrl: 'https://example.com',
      environment: 'staging',
      orderRateLimitMax: 5,
      orderRateLimitWindowSeconds: 300,
      accessTeamDomain: 'team.cloudflareaccess.com',
      accessAud: 'aud-tag',
    });
    expect(normalizeWhatsappNumber('+91 (0) 00000 00000')).toBe('9100000000000');
    expect(telHref('+91 77009 98513')).toBe('tel:+917700998513');
    expect(telHref('080-1234-5678')).toBe('tel:08012345678');
  });

  it('rejects invalid values instead of silently falling back', () => {
    expect(() => parseConfig({ ENVIRONMENT: 'prod' })).toThrow(/Invalid ENVIRONMENT/);
    expect(() => parseConfig({ STORE_WHATSAPP: '12345' })).toThrow(/STORE_WHATSAPP/);
    expect(() => parseConfig({ STORE_WHATSAPP: 'call-me' })).toThrow(/STORE_WHATSAPP/);
    expect(() => parseConfig({ ORDER_RATE_LIMIT_MAX: '0' })).toThrow(/ORDER_RATE_LIMIT_MAX/);
    expect(() => parseConfig({ ORDER_RATE_LIMIT_MAX: 'ten' })).toThrow(/ORDER_RATE_LIMIT_MAX/);
  });

  it('keeps server-only values out of the public config', () => {
    const publicConfig = toPublicConfig(
      parseConfig({
        ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
        ACCESS_AUD: 'aud-tag',
        ORDER_RATE_LIMIT_MAX: '3',
      }),
    );
    expect(publicConfig).not.toHaveProperty('accessTeamDomain');
    expect(publicConfig).not.toHaveProperty('accessAud');
    expect(publicConfig).not.toHaveProperty('orderRateLimitMax');
    expect(Object.keys(publicConfig).sort()).toEqual([
      'environment',
      'siteUrl',
      'storeAddress',
      'storeEmail',
      'storeName',
      'storePhone',
      'storeReplyHours',
      'storeWhatsapp',
    ]);
  });
});
