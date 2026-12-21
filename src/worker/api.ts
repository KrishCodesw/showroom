import { Hono } from 'hono';
import { parseConfig } from '../lib/config';
import type { AppBindings } from './types';

export const api = new Hono<{ Bindings: AppBindings }>();

api.get('/health', async (c) => {
  let databaseOk: boolean;
  try {
    const row = await c.env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>();
    databaseOk = row?.ok === 1;
  } catch (error) {
    console.error('Health check database error:', error);
    databaseOk = false;
  }

  const config = parseConfig(c.env as unknown as Record<string, string | undefined>);

  return c.json(
    {
      ok: databaseOk,
      service: 'bathware-store',
      environment: config.environment,
      database: databaseOk ? 'ok' : 'error',
    },
    databaseOk ? 200 : 503,
  );
});
