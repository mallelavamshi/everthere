import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { requireFamilyParent } from '../services/nannies';
import { usageView } from '../services/billing';

export const billingRoutes = new Hono<AppEnv>();

/** The family's plan and minutes. Parents only (NOT_FOUND for anyone else, nannies included). */
billingRoutes.get('/families/:id/usage', async (c) => {
  const familyId = c.req.param('id');
  await requireFamilyParent(c.env, c.var.userId, familyId);
  return c.json(await usageView(c.env, familyId, Date.now()));
});
