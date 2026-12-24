export type Environment = 'development' | 'staging' | 'production';

export interface StoreConfig {
  storeName: string;
  /** WhatsApp number in E.164 digits only (no +, spaces or dashes). */
  storeWhatsapp: string;
  storeReplyHours: string;
  storeEmail: string;
  storePhone: string;
  storeAddress: string;
  siteUrl: string;
  environment: Environment;
}

export interface ServerConfig extends StoreConfig {
  orderRateLimitMax: number;
  orderRateLimitWindowSeconds: number;
  accessTeamDomain: string;
  accessAud: string;
}

export const DEFAULT_SERVER_CONFIG: ServerConfig = {
  storeName: 'Bath Studio',
  storeWhatsapp: '918976040283',
  storeReplyHours: 'Mon-Fri, 11:00 am - 5:00 pm',
  storeEmail: 'contact@scuba.in',
  storePhone: '+91 8976040283',
  storeAddress: 'Motial Nagar No.1 Goregaon (w), Mumbai-400062',
  siteUrl: 'http://localhost:4321',
  environment: 'development',
  orderRateLimitMax: 10,
  orderRateLimitWindowSeconds: 600,
  accessTeamDomain: '',
  accessAud: '',
};

type EnvSource = Record<string, string | undefined>;

function read(source: EnvSource, key: string): string | undefined {
  const value = source[key];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function readInt(source: EnvSource, key: string, fallback: number): number {
  const raw = read(source, key);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Invalid ${key}: expected a positive integer, got "${raw}"`);
  }
  return value;
}

export function normalizeWhatsappNumber(raw: string): string {
  return raw.replace(/[\s\-()+.]/g, '');
}

/** Builds a `tel:` link while keeping a leading + for international numbers. */
export function telHref(phone: string): string {
  const cleaned = phone.replace(/[^\d+]/g, '');
  const plus = cleaned.startsWith('+') ? '+' : '';
  return `tel:${plus}${cleaned.replace(/\+/g, '')}`;
}

export function parseConfig(source: EnvSource = {}): ServerConfig {
  const environmentRaw = read(source, 'ENVIRONMENT') ?? DEFAULT_SERVER_CONFIG.environment;
  if (environmentRaw !== 'development' && environmentRaw !== 'staging' && environmentRaw !== 'production') {
    throw new Error(`Invalid ENVIRONMENT: "${environmentRaw}"`);
  }

  const whatsappRaw = read(source, 'STORE_WHATSAPP') ?? DEFAULT_SERVER_CONFIG.storeWhatsapp;
  const storeWhatsapp = normalizeWhatsappNumber(whatsappRaw);
  if (!/^\d{10,15}$/.test(storeWhatsapp)) {
    throw new Error('STORE_WHATSAPP must be 10-15 digits in E.164 format without a leading +');
  }

  const siteUrl = (read(source, 'PUBLIC_SITE_URL') ?? DEFAULT_SERVER_CONFIG.siteUrl).replace(/\/+$/, '');

  return {
    storeName: read(source, 'STORE_NAME') ?? DEFAULT_SERVER_CONFIG.storeName,
    storeWhatsapp,
    storeReplyHours: read(source, 'STORE_REPLY_HOURS') ?? DEFAULT_SERVER_CONFIG.storeReplyHours,
    storeEmail: read(source, 'STORE_EMAIL') ?? DEFAULT_SERVER_CONFIG.storeEmail,
    storePhone: read(source, 'STORE_PHONE') ?? DEFAULT_SERVER_CONFIG.storePhone,
    storeAddress: read(source, 'STORE_ADDRESS') ?? DEFAULT_SERVER_CONFIG.storeAddress,
    siteUrl,
    environment: environmentRaw,
    orderRateLimitMax: readInt(source, 'ORDER_RATE_LIMIT_MAX', DEFAULT_SERVER_CONFIG.orderRateLimitMax),
    orderRateLimitWindowSeconds: readInt(
      source,
      'ORDER_RATE_LIMIT_WINDOW_SECONDS',
      DEFAULT_SERVER_CONFIG.orderRateLimitWindowSeconds,
    ),
    accessTeamDomain: read(source, 'ACCESS_TEAM_DOMAIN') ?? '',
    accessAud: read(source, 'ACCESS_AUD') ?? '',
  };
}

export function toPublicConfig(config: ServerConfig): StoreConfig {
  return {
    storeName: config.storeName,
    storeWhatsapp: config.storeWhatsapp,
    storeReplyHours: config.storeReplyHours,
    storeEmail: config.storeEmail,
    storePhone: config.storePhone,
    storeAddress: config.storeAddress,
    siteUrl: config.siteUrl,
    environment: config.environment,
  };
}

/** Values Vite inlines from `.env` for local builds and prerendered pages. */
export function viteEnv(): EnvSource {
  const env = import.meta.env;
  if (!env) return {};
  // Read each key statically: the Cloudflare dev runner cannot dynamically
  // access `import.meta.env`.
  return {
    STORE_NAME: env.STORE_NAME,
    STORE_WHATSAPP: env.STORE_WHATSAPP,
    STORE_REPLY_HOURS: env.STORE_REPLY_HOURS,
    STORE_EMAIL: env.STORE_EMAIL,
    STORE_PHONE: env.STORE_PHONE,
    STORE_ADDRESS: env.STORE_ADDRESS,
    PUBLIC_SITE_URL: env.PUBLIC_SITE_URL,
    ENVIRONMENT: env.ENVIRONMENT,
    ORDER_RATE_LIMIT_MAX: env.ORDER_RATE_LIMIT_MAX,
    ORDER_RATE_LIMIT_WINDOW_SECONDS: env.ORDER_RATE_LIMIT_WINDOW_SECONDS,
    ACCESS_TEAM_DOMAIN: env.ACCESS_TEAM_DOMAIN,
    ACCESS_AUD: env.ACCESS_AUD,
  };
}

/** Public configuration available in pages and islands. Contains no secrets. */
export const publicConfig: StoreConfig = toPublicConfig(parseConfig(viteEnv()));
