import { Hono } from 'hono';
import type { PlatformStatus } from '@everthere/shared';
import type { AppEnv } from '../env';
import { getSettings } from '../services/platform';

export const platformRoutes = new Hono<AppEnv>();

/** Public: the banner (null once it has ended) and whether calls are paused everywhere. */
platformRoutes.get('/platform/status', async (c) => {
  const { banner, calls_paused } = await getSettings(c.env);
  const live = banner && (banner.endsAt == null || banner.endsAt > Date.now()) ? banner : null;
  const body: PlatformStatus = { banner: live, callsPaused: calls_paused };
  return c.json(body);
});
