/// <reference types="astro/client" />

declare module 'cloudflare:workers' {
  import type { D1Database } from '@cloudflare/workers-types';

  /** Runtime Worker bindings and variables for server-rendered Astro pages. */
  export const env: {
    DB?: D1Database;
    [key: string]: unknown;
  };
}
