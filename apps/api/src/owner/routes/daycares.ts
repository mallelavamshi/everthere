import { Hono } from 'hono';
import { z } from 'zod';
import { OrgBody, ReasonBody } from '@everthere/shared';
import type { Env } from '../../env';
import { apiError, readJson } from '../../http';
import { notifyUsers, type PushSender } from '../../services/notify';
import { newId } from '../../lib/ids';
import { recordOps } from '../../services/ops';
import {
  approveDaycare,
  directorInvite,
  expireDirectorInvites,
  directorInviteEmail,
  loadDaycare,
  rejectDaycare,
  suspendDaycare,
  unsuspendDaycare,
} from '../../services/daycares';
import { resendSender, type EmailSender } from '../../services/email';
import { auditedBatch } from '../audit';
import { requireConfirm } from '../confirm';
import { requireRole, type OwnerAppEnv } from '../roles';

const STATUSES = ['pending', 'approved', 'rejected', 'suspended'] as const;
const LIST_LIMIT = 200;

const Reason = z.string().trim().min(5).max(500);
const Email = z.string().trim().toLowerCase().email().max(254);

const CreateBody = OrgBody.required({ licenceNumber: true, state: true, phone: true, directorName: true }).extend({
  directorEmail: Email,
  commissionCents: z.number().int().min(0).max(100000).nullable().optional(),
  demoEnabled: z.boolean().optional(),
  reason: Reason,
});
const ConfirmedReason = ReasonBody.extend({ confirm: z.string().max(254).optional() });
const RejectBody = ConfirmedReason.extend({ publicReason: Reason });
const TermsBody = z.object({
  commissionCents: z.number().int().min(0).max(100000).nullable(),
  demoEnabled: z.boolean(),
  demoMinutesMonthly: z.number().int().min(0).max(2000).nullable(),
  reason: Reason,
});

type OrgDetails = {
  id: string;
  name: string;
  address: string | null;
  timezone: string;
  status: string;
  licence_number: string | null;
  state: string | null;
  phone: string | null;
  website: string | null;
  director_name: string | null;
  director_email: string | null;
  rejected_reason: string | null;
  created_by_owner: number;
  approved_at: number | null;
  approved_by: string | null;
  commission_cents: number | null;
  demo_enabled: number;
  demo_minutes_monthly: number | null;
  demo_topup_seconds: number;
};

export function daycareRoutes(opts: { email?: EmailSender; push?: PushSender; demo?: (orgId: string) => Promise<void> } = {}) {
  const r = new Hono<OwnerAppEnv>();
  const ownerOnly = requireRole('owner');
  const readers = requireRole('owner', 'support');
  const email = (env: Env): EmailSender => opts.email ?? resendSender(env);
  const push: PushSender = opts.push ?? notifyUsers;

  r.get('/owner/daycares', readers, async (c) => {
    const status = c.req.query('status');
    if (status !== undefined && !(STATUSES as readonly string[]).includes(status)) throw apiError('INVALID', 'Unknown status');
    // Oldest first: the order they were registered in (a pending list is a queue).
    const { results } = await c.env.DB
      .prepare(
        `SELECT id, name, status, state, director_name, created_by_owner FROM org ${status ? 'WHERE status = ?' : ''} ORDER BY rowid LIMIT ${LIST_LIMIT}`,
      )
      .bind(...(status ? [status] : []))
      .all<{ id: string; name: string; status: string; state: string | null; director_name: string | null; created_by_owner: number }>();
    return c.json({
      daycares: results.map((o) => ({ id: o.id, name: o.name, status: o.status, state: o.state, directorName: o.director_name, createdByOwner: o.created_by_owner === 1 })),
    });
  });

  r.get('/owner/daycares/:id', readers, async (c) => {
    const id = c.req.param('id');
    const DB = c.env.DB;
    const org = await DB.prepare('SELECT * FROM org WHERE id = ?').bind(id).first<OrgDetails>();
    if (!org) throw apiError('NOT_FOUND', 'Not found');
    const [staff, rooms, invites, directorInviteRow, referrals, ledger] = await Promise.all([
      DB.prepare(
        `SELECT om.user_id, om.role, u.name, u.email FROM org_member om LEFT JOIN user u ON u.id = om.user_id
         WHERE om.org_id = ? ORDER BY om.role, u.name, om.user_id`,
      )
        .bind(id)
        .all<{ user_id: string; role: string; name: string | null; email: string | null }>(),
      DB.prepare(
        `SELECT cl.id, cl.name, (SELECT COUNT(*) FROM classroom_child cc WHERE cc.classroom_id = cl.id) AS children
         FROM classroom cl WHERE cl.org_id = ? ORDER BY cl.name, cl.id`,
      )
        .bind(id)
        .all<{ id: string; name: string; children: number }>(),
      DB.prepare('SELECT id, child_name, status, sent_at, expires_at FROM family_invite WHERE org_id = ? ORDER BY sent_at DESC, id LIMIT 200')
        .bind(id)
        .all<{ id: string; child_name: string; status: string; sent_at: number; expires_at: number }>(),
      DB.prepare(`SELECT expires_at, used_at FROM invite_code WHERE type = 'director' AND json_extract(payload, '$.orgId') = ? ORDER BY expires_at DESC LIMIT 1`)
        .bind(id)
        .first<{ expires_at: number; used_at: number | null }>(),
      DB.prepare('SELECT status, COUNT(*) AS n FROM daycare_referral WHERE org_id = ? GROUP BY status').bind(id).all<{ status: string; n: number }>(),
      DB.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS total FROM daycare_ledger WHERE org_id = ?').bind(id).first<{ total: number }>(),
    ]);
    const now = Date.now();
    return c.json({
      id: org.id,
      name: org.name,
      address: org.address,
      timezone: org.timezone,
      status: org.status,
      licenceNumber: org.licence_number,
      state: org.state,
      phone: org.phone,
      website: org.website,
      directorName: org.director_name,
      directorEmail: org.director_email,
      rejectedReason: org.rejected_reason,
      createdByOwner: org.created_by_owner === 1,
      approvedAt: org.approved_at,
      approvedBy: org.approved_by,
      commissionCents: org.commission_cents,
      staff: staff.results.map((s) => ({ userId: s.user_id, role: s.role, name: s.name ?? '', email: s.email ?? '' })),
      classrooms: rooms.results.map((k) => ({ id: k.id, name: k.name, children: k.children })),
      invites: invites.results.map((i) => ({ id: i.id, childName: i.child_name, status: i.status, sentAt: i.sent_at, expiresAt: i.expires_at })),
      directorInvite: directorInviteRow ? (directorInviteRow.used_at != null ? 'used' : directorInviteRow.expires_at <= now ? 'expired' : 'sent') : null,
      referrals: Object.fromEntries(referrals.results.map((x) => [x.status, x.n])),
      demo: { enabled: org.demo_enabled === 1, minutesMonthly: org.demo_minutes_monthly, topupSeconds: org.demo_topup_seconds },
      ledgerTotalCents: ledger?.total ?? 0,
    });
  });

  r.post('/owner/daycares', ownerOnly, async (c) => {
    const body = CreateBody.parse(await readJson(c));
    const staff = c.get('staff');
    const now = Date.now();
    const id = newId();
    const invite = await directorInvite(c.env, id, body.directorEmail, now);
    await auditedBatch(
      c.env,
      staff,
      { action: 'daycare.create', targetType: 'org', targetId: id, reason: body.reason, details: { createdByOwner: true } },
      [
        c.env.DB
          .prepare(
            `INSERT INTO org (id, name, address, timezone, status, licence_number, state, phone, website, director_name, director_email,
                              created_by_owner, approved_at, approved_by, commission_cents, demo_enabled)
             VALUES (?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
          )
          .bind(
            id,
            body.name,
            body.address,
            body.timezone,
            body.licenceNumber,
            body.state,
            body.phone,
            body.website || null,
            body.directorName,
            body.directorEmail,
            now,
            staff.email,
            body.commissionCents ?? null,
            body.demoEnabled === false ? 0 : 1,
          ),
        invite.stmt,
      ],
      now,
    );
    let emailSent = true;
    try {
      await email(c.env).send(directorInviteEmail(c.env, { to: body.directorEmail, directorName: body.directorName, orgName: body.name, token: invite.token }));
    } catch (e) {
      emailSent = false;
      // Never the address, the link or the token: only that it failed, and why in a few words.
      await recordOps(c.env, { source: 'email', kind: 'send_failed', detail: `director invite: ${e instanceof Error ? e.message : 'error'}` });
    }
    return c.json({ id, emailSent }, emailSent ? 201 : 200);
  });

  // Sends the director a fresh invite (to a new address if given); links sent before stop working.
  r.post('/owner/daycares/:id/director-invite', ownerOnly, async (c) => {
    const body = ReasonBody.extend({ directorEmail: Email.optional() }).parse(await readJson(c));
    const org = await c.env.DB
      .prepare('SELECT id, name, director_name, director_email FROM org WHERE id = ?')
      .bind(c.req.param('id'))
      .first<{ id: string; name: string; director_name: string | null; director_email: string | null }>();
    if (!org) throw apiError('NOT_FOUND', 'Not found');
    const to = body.directorEmail ?? org.director_email;
    if (!to) throw apiError('INVALID', 'Enter the director\'s email address.');
    const now = Date.now();
    const invite = await directorInvite(c.env, org.id, to, now);
    await auditedBatch(
      c.env,
      c.get('staff'),
      { action: 'daycare.director_invite', targetType: 'org', targetId: org.id, reason: body.reason, details: {} },
      [
        expireDirectorInvites(c.env, org.id, now),
        invite.stmt,
        c.env.DB.prepare('UPDATE org SET director_email = ? WHERE id = ?').bind(to, org.id),
      ],
      now,
    );
    let emailSent = true;
    try {
      await email(c.env).send(directorInviteEmail(c.env, { to, directorName: org.director_name?.trim() || 'there', orgName: org.name, token: invite.token }));
    } catch (e) {
      emailSent = false;
      await recordOps(c.env, { source: 'email', kind: 'send_failed', detail: `director invite: ${e instanceof Error ? e.message : 'error'}` });
    }
    return c.json({ emailSent });
  });

  r.post('/owner/daycares/:id/approve', ownerOnly, async (c) => {
    const body = ReasonBody.parse(await readJson(c));
    await approveDaycare(c.env, c.req.param('id'), c.get('staff'), body.reason, Date.now(), {
      email: email(c.env),
      push,
      demo: opts.demo ?? (async () => {}),
    });
    return c.json({ ok: true });
  });

  r.post('/owner/daycares/:id/reject', ownerOnly, async (c) => {
    const body = RejectBody.parse(await readJson(c));
    const org = await loadDaycare(c.env, c.req.param('id'));
    requireConfirm(body.confirm, org.name);
    await rejectDaycare(c.env, org.id, c.get('staff'), body.reason, body.publicReason, Date.now());
    return c.json({ ok: true });
  });

  r.post('/owner/daycares/:id/suspend', ownerOnly, async (c) => {
    const body = ConfirmedReason.parse(await readJson(c));
    const org = await loadDaycare(c.env, c.req.param('id'));
    requireConfirm(body.confirm, org.name);
    await suspendDaycare(c.env, org.id, c.get('staff'), body.reason, Date.now());
    return c.json({ ok: true });
  });

  r.post('/owner/daycares/:id/unsuspend', ownerOnly, async (c) => {
    const body = ReasonBody.parse(await readJson(c));
    await unsuspendDaycare(c.env, c.req.param('id'), c.get('staff'), body.reason, Date.now());
    return c.json({ ok: true });
  });

  r.put('/owner/daycares/:id/terms', ownerOnly, async (c) => {
    const body = TermsBody.parse(await readJson(c));
    const org = await loadDaycare(c.env, c.req.param('id'));
    await auditedBatch(
      c.env,
      c.get('staff'),
      {
        action: 'daycare.terms',
        targetType: 'org',
        targetId: org.id,
        reason: body.reason,
        details: { commissionCents: body.commissionCents, demoEnabled: body.demoEnabled, demoMinutesMonthly: body.demoMinutesMonthly },
      },
      [
        c.env.DB
          .prepare('UPDATE org SET commission_cents = ?, demo_enabled = ?, demo_minutes_monthly = ? WHERE id = ?')
          .bind(body.commissionCents, body.demoEnabled ? 1 : 0, body.demoMinutesMonthly, org.id),
      ],
    );
    return c.json({ ok: true });
  });

  return r;
}
