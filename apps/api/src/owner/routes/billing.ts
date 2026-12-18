import { Hono } from 'hono';
import { CompBody, GrantMinutesBody, ReasonBody, type BillingErrorView, type BillingEventView, type BillingGrantView, type BillingPackView, type FamilyBillingView } from '@everthere/shared';
import type { Env } from '../../env';
import { apiError, readJson } from '../../http';
import { newId } from '../../lib/ids';
import { effectiveStatus, loadSubscription, usageView } from '../../services/billing';
import { compStmt, goodwillUsedRecently, GOODWILL_WINDOW_MS, grantMinutesStmts, revokeGrantStmt } from '../../services/grants';
import { auditedBatch, auditStmtIf } from '../audit';
import { requireConfirm } from '../confirm';
import { requireRole, type OwnerAppEnv } from '../roles';

const DAY_MS = 86_400_000;
const EVENTS = 100;
const GOODWILL_MINUTES = 60;
const notFound = () => apiError('NOT_FOUND', 'Not found');

/** A billing event in plain words. */
export function eventLabel(type: string | null, cancelReason: string | null, periodType: string | null): string {
  const trial = periodType === 'TRIAL';
  switch (type) {
    case 'CANCELLATION':
      return cancelReason === 'CUSTOMER_SUPPORT' ? 'Refunded by Google' : 'Cancelled';
    case 'INITIAL_PURCHASE':
      return trial ? 'Free trial started' : 'Started paying';
    case 'RENEWAL':
      return trial ? 'Free trial started' : 'Renewed';
    case 'BILLING_ISSUE':
      return 'Payment problem';
    case 'EXPIRATION':
      return 'Plan ended';
    case 'PRODUCT_CHANGE':
      return 'Plan changed';
    case 'UNCANCELLATION':
      return 'Turned back on';
    case 'SUBSCRIPTION_PAUSED':
      return 'Paused';
    case 'TRANSFER':
      return 'Moved to another account';
    case 'NON_RENEWING_PURCHASE':
      return 'Minute pack bought';
    default:
      return type ? 'Other plan change' : 'Unreadable event';
  }
}

type EventRow = { event_id: string; family_id: string | null; type: string | null; cancel_reason: string | null; period_type: string | null; price_usd: number | null; outcome: string | null; store_order_id: string | null; at: number };
const EVENT_COLUMNS = `event_id, family_id, type, cancel_reason, period_type, price_usd, outcome, store_order_id, COALESCE(event_at, received_at) AS at`;

async function requireFamily(env: Pick<Env, 'DB'>, id: string): Promise<void> {
  if (!(await env.DB.prepare('SELECT 1 FROM family WHERE id = ?').bind(id).first())) throw notFound();
}

async function familyBilling(env: Pick<Env, 'DB'>, id: string, now: number): Promise<FamilyBillingView> {
  const P = <T>(sql: string, ...b: unknown[]) => env.DB.prepare(sql).bind(...b).all<T>().then((r) => r.results);
  const [sub, usage, grants, packs, events] = await Promise.all([
    loadSubscription(env, id),
    usageView(env, id, now),
    P<{ id: string; starts_at: number; ends_at: number; reason: string; created_by: string; created_at: number; revoked_at: number | null }>(
      'SELECT id, starts_at, ends_at, reason, created_by, created_at, revoked_at FROM plan_grant WHERE family_id = ? ORDER BY created_at DESC, id',
      id,
    ),
    P<{ id: string; minutes: number; purchased_at: number; store_txn_id: string }>(
      'SELECT id, minutes, purchased_at, store_txn_id FROM minute_pack WHERE family_id = ? ORDER BY purchased_at DESC, id',
      id,
    ),
    P<EventRow>(`SELECT ${EVENT_COLUMNS} FROM revenuecat_event WHERE family_id = ? ORDER BY at DESC, event_id LIMIT ${EVENTS}`, id),
  ]);
  return {
    plan: {
      usage,
      effectiveStatus: effectiveStatus(sub, now),
      productId: sub?.product_id ?? null,
      periodEnd: sub?.period_end ?? null,
      isTrial: sub?.is_trial === 1,
    },
    grants: grants.map((g): BillingGrantView => ({
      id: g.id,
      startsAt: g.starts_at,
      endsAt: g.ends_at,
      reason: g.reason,
      createdBy: g.created_by,
      createdAt: g.created_at,
      revokedAt: g.revoked_at,
      active: g.revoked_at == null && g.starts_at <= now && g.ends_at > now,
    })),
    packs: packs.map((p): BillingPackView => {
      const source = p.store_txn_id.startsWith('grant:goodwill:') ? 'goodwill' : p.store_txn_id.startsWith('grant:') ? 'grant' : 'bought';
      return { id: p.id, minutes: p.minutes, purchasedAt: p.purchased_at, source, ...(source === 'bought' ? { storeOrderId: p.store_txn_id } : {}) };
    }),
    events: events.map((e): BillingEventView => ({ at: e.at, label: eventLabel(e.type, e.cancel_reason, e.period_type), priceUsd: e.price_usd, outcome: e.outcome, ...(e.store_order_id ? { storeOrderId: e.store_order_id } : {}) })),
  };
}

export function billingRoutes() {
  const r = new Hono<OwnerAppEnv>();
  const both = requireRole('owner', 'support');
  const ownerOnly = requireRole('owner');

  r.get('/owner/families/:id/billing', both, async (c) => {
    const id = c.req.param('id');
    await requireFamily(c.env, id);
    return c.json(await familyBilling(c.env, id, Date.now()));
  });

  r.get('/owner/billing/errors', both, async (c) => {
    const { results } = await c.env.DB
      .prepare(`SELECT ${EVENT_COLUMNS} FROM revenuecat_event WHERE outcome LIKE 'ignored:%' ORDER BY at DESC, event_id LIMIT ${EVENTS}`)
      .all<EventRow>();
    const items = results.map((e): BillingErrorView => ({
      at: e.at,
      eventId: e.event_id,
      familyId: e.family_id,
      label: eventLabel(e.type, e.cancel_reason, e.period_type),
      reason: (e.outcome ?? '').replace(/^ignored:/, ''),
    }));
    return c.json({ items });
  });

  r.post('/owner/families/:id/grant-minutes', ownerOnly, async (c) => {
    const id = c.req.param('id');
    const body = GrantMinutesBody.parse(await readJson(c));
    await requireFamily(c.env, id);
    const now = Date.now();
    await auditedBatch(
      c.env,
      c.get('staff'),
      { action: 'grant.minutes', targetType: 'family', targetId: id, reason: body.reason, details: { minutes: body.minutes } },
      grantMinutesStmts(c.env, id, body.minutes, newId(), now),
      now,
    );
    return c.json({ ok: true });
  });

  r.post('/owner/families/:id/goodwill-pack', both, async (c) => {
    const id = c.req.param('id');
    const body = ReasonBody.parse(await readJson(c));
    const staff = c.get('staff');
    await requireFamily(c.env, id);
    const now = Date.now();
    // The owner may give another; support may give one every 30 days.
    if (staff.role !== 'owner' && (await goodwillUsedRecently(c.env, id, now))) {
      throw apiError('INVALID', `This family had a goodwill pack in the last ${GOODWILL_WINDOW_MS / DAY_MS} days`);
    }
    await auditedBatch(
      c.env,
      staff,
      { action: 'grant.goodwill', targetType: 'family', targetId: id, reason: body.reason, details: { minutes: GOODWILL_MINUTES } },
      grantMinutesStmts(c.env, id, GOODWILL_MINUTES, `goodwill:${newId()}`, now),
      now,
    );
    return c.json({ ok: true });
  });

  r.post('/owner/families/:id/comp', ownerOnly, async (c) => {
    const id = c.req.param('id');
    const body = CompBody.parse(await readJson(c));
    await requireFamily(c.env, id);
    // The console sends what was typed: "30" counts as 30.
    const typed = typeof body.confirm === 'string' && /^\d+$/.test(body.confirm.trim()) ? Number(body.confirm.trim()) : body.confirm;
    requireConfirm(typed, body.days);
    const staff = c.get('staff');
    const now = Date.now();
    const grantId = newId();
    await auditedBatch(
      c.env,
      staff,
      { action: 'grant.comp', targetType: 'family', targetId: id, reason: body.reason, details: { days: body.days } },
      [compStmt(c.env, { id: grantId, familyId: id, startsAt: now, endsAt: now + body.days * DAY_MS, reason: body.reason, createdBy: staff.email, now })],
      now,
    );
    return c.json({ ok: true, id: grantId });
  });

  r.post('/owner/grants/:id/revoke', ownerOnly, async (c) => {
    const id = c.req.param('id');
    const body = ReasonBody.parse(await readJson(c));
    const grant = await c.env.DB.prepare('SELECT revoked_at FROM plan_grant WHERE id = ?').bind(id).first<{ revoked_at: number | null }>();
    if (!grant) throw notFound();
    if (grant.revoked_at != null) throw apiError('INVALID', 'This grant has already ended.');
    const now = Date.now();
    // The audit row is judged before the update, so a revoke that lost a race writes nothing.
    await c.env.DB.batch([
      auditStmtIf(c.env, c.get('staff'), { action: 'grant.revoke', targetType: 'grant', targetId: id, reason: body.reason, details: {} }, now, 'EXISTS (SELECT 1 FROM plan_grant WHERE id = ? AND revoked_at IS NULL)', [id]),
      revokeGrantStmt(c.env, id, now),
    ]);
    return c.json({ ok: true });
  });

  return r;
}
