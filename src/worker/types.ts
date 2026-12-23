import type { D1Database, R2Bucket } from '@cloudflare/workers-types';

export interface AppBindings {
  DB: D1Database;
  IMAGES: R2Bucket;
  ASSETS: { fetch(request: Request): Promise<Response> };
  STORE_NAME?: string;
  STORE_WHATSAPP?: string;
  STORE_REPLY_HOURS?: string;
  PUBLIC_SITE_URL?: string;
  ENVIRONMENT?: string;
  ORDER_RATE_LIMIT_MAX?: string;
  ORDER_RATE_LIMIT_WINDOW_SECONDS?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  /** Worker secret for the built-in /admin password login (16+ chars). */
  ADMIN_PASSWORD?: string;
}
