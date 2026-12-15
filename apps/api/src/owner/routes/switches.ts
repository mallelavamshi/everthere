import { Hono } from 'hono';
import { z } from 'zod';
import { ConfirmedReasonBody } from '@everthere/shared';
import type { Env } from '../../env';
import { apiError, readJson } from '../../http';
import { napster as makeNapster } from '../../napster/client';
import { guardHistory, guardStatus, rollMonthIfNeeded } from '../../services/creditGuard';
import { getSettings, setSettingStmt, type Banner, type SettingKey } from '../../services/platform';
import type { SessionNapster } from '../../services/sessions';
import { auditedBatch } from '../audit';
import { requireConfirm } from '../confirm';
import { requireRole, type OwnerAppEnv } from '../roles';
import { endAllCalls } from './safety';

const MAINTENANCE_TEXT = 'EverThere is having a short tune-up. Calls will be back soon.';

const int = (min: number, max: number) => z.number().int().min(min).max(max);
/** The program settings an owner may change, with their bounds. Anything else is rejected. */
const SettingsValues = z
  .object({
    family_daily_minutes_cap: int(1, 600).nullable(),
    daycare_commission_default_cents: int(0, 100000),
    daycare_real_call_min_seconds: int(10, 600),
    daycare_real_calls_required: int(0, 20),
    daycare_paid_months_required: int(1, 12),
    daycare_demo_minutes_monthly: int(0, 2000),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change' });

const Reasoned = ConfirmedReasonBody;
const CapBody = Reasoned.extend({ capUsd: z.number().positive().finite() });
const PausedBody = Reasoned.extend({ paused: z.boolean() });
const BannerValue = z.object({
  text: z.string().trim().min(1).max(200),
  level: z.enum(['info', 'warning']),
  endsAt: z.number().int().nullable(),
});
const BannerBody = Reasoned.extend({ banner: BannerValue.nullable() });
const MaintenanceBody = Reasoned.extend({ on: z.boolean(), text: z.string().trim().min(1).max(200).optional() });
const SettingsBody = Reasoned.extend({ values: SettingsValues });

export function switchRoutes(opts: { napster?: SessionNapster } = {}) {
  const r = new Hono<OwnerAppEnv>();
  const ownerOnly = requireRole('owner');
  const napster = (env: Env): SessionNapster => opts.napster ?? makeNapster(env.NAPSTER_API_KEY);

  r.get('/owner/switches', ownerOnly, async (c) => {
    return c.json({ settings: await getSettings(c.env), creditGuard: await guardStatus(c.env), history: await guardHistory(c.env) });
  });

  r.put('/owner/switches/cap', ownerOnly, async (c) => {
    const body = CapBody.parse(await readJson(c));
    const now = Date.now();
    await rollMonthIfNeeded(c.env, now);
    await auditedBatch(
      c.env,
      c.get('staff'),
      { action: 'switch.cap', targetType: 'platform', targetId: 'credit_guard', reason: body.reason, details: { capUsd: body.capUsd } },
      [
        c.env.DB
          .prepare('INSERT INTO credit_guard (id, cap_usd, spent_usd) VALUES (1, ?, 0) ON CONFLICT (id) DO UPDATE SET cap_usd = excluded.cap_usd')
          .bind(body.capUsd),
      ],
      now,
    );
    return c.json({ ok: true });
  });

  r.put('/owner/switches/calls-paused', ownerOnly, async (c) => {
    const body = PausedBody.parse(await readJson(c));
    if (body.paused) requireConfirm(body.confirm, 'PAUSE');
    const staff = c.get('staff');
    const now = Date.now();
    await auditedBatch(
      c.env,
      staff,
      { action: 'switch.calls_paused', targetType: 'platform', targetId: 'calls_paused', reason: body.reason, details: { paused: body.paused } },
      [setSettingStmt(c.env, 'calls_paused', body.paused, staff.email, now)],
      now,
    );
    return c.json({ ok: true });
  });

  r.post('/owner/switches/end-all-calls', ownerOnly, async (c) => {
    const body = Reasoned.parse(await readJson(c));
    return c.json(await endAllCalls(c.env, c.get('staff'), napster(c.env), body));
  });

  r.put('/owner/switches/banner', ownerOnly, async (c) => {
    const body = BannerBody.parse(await readJson(c));
    const banner: Banner | null = body.banner;
    const now = Date.now();
    if (banner) {
      requireConfirm(body.confirm, 'SHOW');
      if (banner.endsAt !== null && banner.endsAt <= now) {
        throw apiError('INVALID', 'The end time must be in the future');
      }
    }
    const staff = c.get('staff');
    const details: Record<string, string | number | boolean | null> = banner ? { level: banner.level, endsAt: banner.endsAt, length: banner.text.length } : { cleared: true };
    await auditedBatch(
      c.env,
      staff,
      { action: 'switch.banner', targetType: 'platform', targetId: 'banner', reason: body.reason, details },
      [setSettingStmt(c.env, 'banner', banner, staff.email, now)],
      now,
    );
    return c.json({ ok: true });
  });

  r.put('/owner/switches/maintenance', ownerOnly, async (c) => {
    const body = MaintenanceBody.parse(await readJson(c));
    if (body.on) requireConfirm(body.confirm, 'PAUSE');
    const staff = c.get('staff');
    const now = Date.now();
    const banner: Banner | null = body.on ? { text: body.text ?? MAINTENANCE_TEXT, level: 'warning', endsAt: null } : null;
    await auditedBatch(
      c.env,
      staff,
      { action: 'switch.maintenance', targetType: 'platform', targetId: 'maintenance', reason: body.reason, details: { on: body.on } },
      [setSettingStmt(c.env, 'banner', banner, staff.email, now), setSettingStmt(c.env, 'calls_paused', body.on, staff.email, now)],
      now,
    );
    return c.json({ ok: true });
  });

  r.put('/owner/switches/settings', ownerOnly, async (c) => {
    const body = SettingsBody.parse(await readJson(c));
    const staff = c.get('staff');
    const now = Date.now();
    const entries = Object.entries(body.values) as [SettingKey, number | null][];
    await auditedBatch(
      c.env,
      staff,
      { action: 'settings.update', targetType: 'platform', targetId: 'settings', reason: body.reason, details: Object.fromEntries(entries) },
      entries.map(([k, v]) => setSettingStmt(c.env, k, v, staff.email, now)),
      now,
    );
    return c.json({ ok: true });
  });

  return r;
}
