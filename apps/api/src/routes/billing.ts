import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { requireFamilyParent } from '../services/nannies';
import { usageView } from '../services/billing';
import { hitRateLimit } from '../services/demo';
import { recordOps } from '../services/ops';
import type { BillingOfferingView } from '@everthere/shared';

const DAY_MS = 86_400_000;

export const billingRoutes = new Hono<AppEnv>();

/** The family's plan and minutes. Parents only (NOT_FOUND for anyone else, nannies included). */
billingRoutes.get('/families/:id/usage', async (c) => {
  const familyId = c.req.param('id');
  await requireFamilyParent(c.env, c.var.userId, familyId);
  return c.json(await usageView(c.env, familyId, Date.now()));
});

/** Daycare-invited families get the plan without a free trial (design 7.4); everyone else the default. */
billingRoutes.get('/billing/offering', async (c) => {
  const row = await c.env.DB
    .prepare('SELECT 1 AS x FROM family_member fm JOIN daycare_referral r ON r.family_id = fm.family_id WHERE fm.user_id = ? LIMIT 1')
    .bind(c.var.userId)
    .first();
  const body: BillingOfferingView = { offering: row ? 'daycare' : 'default' };
  return c.json(body);
});

/** The app could not find the offering it asked for and fell back: shows on the health page, once per user per day. */
billingRoutes.post('/billing/offering-missing', async (c) => {
  const day = new Date().toISOString().slice(0, 10);
  if (await hitRateLimit(c.env, `offering-missing:${c.var.userId}:${day}`, 1, DAY_MS)) {
    await recordOps(c.env, { source: 'revenuecat', kind: 'offering_missing' });
  }
  return c.body(null, 204);
});
