import { Hono, type MiddlewareHandler } from 'hono';
import { CreditGuardBody, DemoFixture } from '@everthere/shared';
import type { AppEnv } from '../env';
import { apiError, readJson } from '../http';
import { timingSafeEqualHex } from '../lib/crypto';
import { seedDemoWorld } from '../services/demo';
import { guardPeriod, readGuard, rollMonthIfNeeded } from '../services/creditGuard';

/**
 * Admin routes authenticate with the X-Admin-Token header ONLY (Clerk is skipped for /api/admin/, see
 * PUBLIC_PREFIXES). Constant-time comparison against env.ADMIN_TOKEN; an unset or empty ADMIN_TOKEN refuses everything.
 */
export const requireAdminToken: MiddlewareHandler<AppEnv> = async (c, next) => {
  const expected = c.env.ADMIN_TOKEN;
  const given = c.req.header('X-Admin-Token') ?? '';
  const ok = typeof expected === 'string' && expected.length > 0 && timingSafeEqualHex(given, expected);
  if (!ok) throw apiError('UNAUTHENTICATED', 'Admin token required');
  await next();
};

async function guardView(env: AppEnv['Bindings']) {
  await rollMonthIfNeeded(env);
  const { capUsd, spentUsd } = await readGuard(env);
  return { capUsd, spentUsd, period: guardPeriod(env) };
}

export const adminRoutes = new Hono<AppEnv>();

adminRoutes.use('/admin/*', requireAdminToken);

adminRoutes.get('/admin/credit-guard', async (c) => c.json(await guardView(c.env)));

adminRoutes.put('/admin/credit-guard', async (c) => {
  const { capUsd } = CreditGuardBody.parse(await readJson(c));
  await c.env.DB
    .prepare('INSERT INTO credit_guard (id, cap_usd, spent_usd) VALUES (1, ?, 0) ON CONFLICT (id) DO UPDATE SET cap_usd = excluded.cap_usd')
    .bind(capUsd)
    .run();
  return c.json(await guardView(c.env));
});

/** Body: the fixture JSON written by scripts/seed/seed.ts. Idempotent. */
adminRoutes.put('/admin/seed', async (c) => {
  const fixture = DemoFixture.parse(await readJson(c));
  await seedDemoWorld(c.env, fixture);
  return c.json({ ok: true, seededAt: fixture.seededAt, personas: fixture.personas });
});
