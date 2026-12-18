import { Hono } from 'hono';
import { OVERVIEW_DAYS, type OverviewDays } from '@everthere/shared';
import { apiError } from '../../http';
import { overview } from '../../services/metrics';
import { requireRole, type OwnerAppEnv } from '../roles';

export const overviewRoutes = new Hono<OwnerAppEnv>();

overviewRoutes.use('/owner/overview', requireRole('owner', 'support'));

overviewRoutes.get('/owner/overview', async (c) => {
  const raw = c.req.query('days');
  const days = raw === undefined ? 30 : Number(raw);
  if (raw === '' || (raw !== undefined && !/^\d+$/.test(raw)) || !(OVERVIEW_DAYS as readonly number[]).includes(days)) throw apiError('INVALID', 'days must be 7, 30 or 90');
  return c.json(await overview(c.env, { days: days as OverviewDays, now: Date.now() }));
});
