import { Hono } from 'hono';
import { z } from 'zod';
import { OrgBody, ReasonBody, type OwnerDaycareDetail, type OwnerDaycareRow } from '@everthere/shared';
import type { Env } from '../../env';
import { apiError, readJson } from '../../http';
import { notifyUsers, type PushSender } from '../../services/notify';
import { newId } from '../../lib/ids';
import { recordOps } from '../../services/ops';
import { createDaycareDemo, demoAllowance, demoIds, demoWindow, ensureDaycareDemo, fillMissingDemoAvatars } from '../../services/daycareDemo';
import { MEDIA_URL_TTL_MS, signMediaUrl } from '../../routes/media';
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
import { cloudflareSender, type EmailSender } from '../../services/email';
import { auditedBatch, auditStmtIf } from '../audit';
import { clerkVerifiedEmail, type VerifiedEmailFetcher } from '../../auth/clerkAdmin';
import { isStaffUser } from '../staff';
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

const TopupBody = z.object({ minutes: z.number().int().min(1).max(1000), reason: Reason });
const AddDemoAvatarBody = z.object({ avatarId: z.string().min(1).max(100), reason: Reason });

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
  demo_topup_window_start: number | null;
};

export function daycareRoutes(opts: { email?: EmailSender; push?: PushSender; demo?: (orgId: string) => Promise<void>; fetchVerifiedEmail?: VerifiedEmailFetcher } = {}) {
  const r = new Hono<OwnerAppEnv>();
  const ownerOnly = requireRole('owner');
  const readers = requireRole('owner', 'support');
  const email = (env: Env): EmailSender => opts.email ?? cloudflareSender(env);
  const push: PushSender = opts.push ?? notifyUsers;
  const makeDemo = (env: Env) => opts.demo ?? (async (orgId: string) => void (await createDaycareDemo(env, orgId, Date.now())));

  r.get('/owner/daycares', readers, async (c) => {
    const status = c.req.query('status');
    if (status !== undefined && !(STATUSES as readonly string[]).includes(status)) throw apiError('INVALID', 'Unknown status');
    // Oldest first by default: the order they were registered in (a pending list is a queue). order=newest turns it round.
    const order = c.req.query('order');
    if (order !== undefined && order !== 'newest') throw apiError('INVALID', 'Unknown order');
    const { results } = await c.env.DB
      .prepare(
        `SELECT id, name, status, state, director_name, created_by_owner, approved_at,
           (SELECT COUNT(*) FROM daycare_referral r WHERE r.org_id = org.id) AS families
         FROM org ${status ? 'WHERE status = ?' : ''} ORDER BY rowid ${order === 'newest' ? 'DESC' : ''} LIMIT ${LIST_LIMIT}`,
      )
      .bind(...(status ? [status] : []))
      .all<{ id: string; name: string; status: string; state: string | null; director_name: string | null; created_by_owner: number; approved_at: number | null; families: number }>();
    const daycares: OwnerDaycareRow[] = results.map((o) => ({ id: o.id, name: o.name, status: o.status, state: o.state, directorName: o.director_name, createdByOwner: o.created_by_owner === 1, approvedAt: o.approved_at, families: o.families }));
    return c.json({ daycares });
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
    const demoFam = await DB.prepare(`SELECT id FROM family WHERE kind = 'daycare_demo' AND org_id = ?`).bind(id).first<{ id: string }>();
    // Always an object (the switch and the monthly amount belong to the daycare); familyId is null until its demo exists.
    const demo = {
      familyId: demoFam?.id ?? null,
      hasAvatar: false,
      enabled: org.demo_enabled === 1,
      minutesUsed: 0,
      minutesIncluded: 0,
      minutesMonthly: org.demo_minutes_monthly,
      topupSeconds: org.approved_at != null && org.demo_topup_window_start === demoWindow(org.approved_at, now).start ? org.demo_topup_seconds : 0,
    };
    if (demoFam) {
      const [allow, avatar] = await Promise.all([
        demoAllowance(c.env, { ...org, approved_at: org.approved_at ?? now }, now, demoFam.id),
        DB.prepare('SELECT 1 AS x FROM avatar WHERE id = ?').bind(demoIds(id).avatarId).first(),
      ]);
      Object.assign(demo, { hasAvatar: avatar !== null, minutesUsed: Math.floor(allow.used / 60), minutesIncluded: Math.floor(allow.included / 60) });
    }
    const view: OwnerDaycareDetail = {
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
      demo,
      ledgerTotalCents: ledger?.total ?? 0,
    };
    return c.json(view);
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
    // Created approved, so its demo is made now, the same way as on approval (a failure never undoes the daycare).
    try {
      await makeDemo(c.env)(id);
    } catch (e) {
      await recordOps(c.env, { source: 'api', kind: 'demo_setup_failed', detail: e instanceof Error ? e.name : 'error' });
    }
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
      demo: makeDemo(c.env),
      verifiedEmail: opts.fetchVerifiedEmail ?? clerkVerifiedEmail(c.env),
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
    const wasOn = (await c.env.DB.prepare('SELECT demo_enabled FROM org WHERE id = ?').bind(org.id).first<{ demo_enabled: number }>())?.demo_enabled === 1;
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
    // Switching the demo on may be the first time it can be made.
    if (body.demoEnabled && !wasOn) await ensureDaycareDemo(c.env, org.id, Date.now());
    return c.json({ ok: true });
  });

  // Manual retry of a daycare's demo setup (for example after a failure shown in the console).
  r.post('/owner/daycares/:id/demo-setup', ownerOnly, async (c) => {
    const body = ReasonBody.parse(await readJson(c));
    const org = await loadDaycare(c.env, c.req.param('id'));
    if (org.status !== 'approved') throw apiError('INVALID', 'Only an approved daycare has a demo.');
    await auditedBatch(c.env, c.get('staff'), { action: 'daycare.demo_setup', targetType: 'org', targetId: org.id, reason: body.reason, details: {} }, []);
    await makeDemo(c.env)(org.id);
    return c.json({ ok: true });
  });

  // Adds minutes to the daycare's demo for the current month only (a new month starts from the monthly amount again).
  r.post('/owner/daycares/:id/demo-topup', ownerOnly, async (c) => {
    const body = TopupBody.parse(await readJson(c));
    const org = await c.env.DB.prepare('SELECT id, approved_at FROM org WHERE id = ?').bind(c.req.param('id')).first<{ id: string; approved_at: number | null }>();
    if (!org) throw apiError('NOT_FOUND', 'Not found');
    if (org.approved_at == null) throw apiError('INVALID', "This daycare isn't approved yet, so it has no demo.");
    const now = Date.now();
    const { start } = demoWindow(org.approved_at, now);
    await auditedBatch(
      c.env,
      c.get('staff'),
      { action: 'daycare.demo_topup', targetType: 'org', targetId: org.id, reason: body.reason, details: { minutes: body.minutes, windowStart: start } },
      [
        // One statement, so two top-ups at once both land: in the same window it adds, in a new one it starts over.
        c.env.DB
          .prepare(
            `UPDATE org SET demo_topup_seconds = CASE WHEN demo_topup_window_start = ?1 THEN demo_topup_seconds ELSE 0 END + ?2,
                            demo_topup_window_start = ?1 WHERE id = ?3`,
          )
          .bind(start, body.minutes * 60, org.id),
      ],
      now,
    );
    return c.json({ ok: true });
  });

  // ---- the shared demo-avatar library ----------------------------------------------------------------------------

  r.get('/owner/demo-avatars', readers, async (c) => {
    const { results } = await c.env.DB
      .prepare(
        `SELECT d.id, d.parent_title, d.photo_key, d.added_at,
           (SELECT COUNT(DISTINCT f.org_id) FROM avatar a
              JOIN family_member fm ON fm.user_id = a.user_id
              JOIN family f ON f.id = fm.family_id AND f.kind = 'daycare_demo'
            WHERE a.napster_agent_id = d.napster_agent_id) AS used_by
         FROM demo_avatar d WHERE d.removed_at IS NULL ORDER BY d.added_at, d.id`,
      )
      .all<{ id: string; parent_title: string; photo_key: string | null; added_at: number; used_by: number }>();
    const avatars = await Promise.all(
      results.map(async (d) => ({
        id: d.id,
        parentTitle: d.parent_title,
        ...(d.photo_key ? { photoUrl: await signMediaUrl(c.env, d.photo_key, MEDIA_URL_TTL_MS) } : {}),
        addedAt: d.added_at,
        usedBy: d.used_by,
      })),
    );
    return c.json({ avatars });
  });

  // "Use as a demo avatar": copies an approved avatar's Napster agent into the library.
  r.post('/owner/demo-avatars', ownerOnly, async (c) => {
    const body = AddDemoAvatarBody.parse(await readJson(c));
    const a = await c.env.DB
      .prepare('SELECT id, user_id, status, napster_agent_id, napster_companion_id, photo_key, parent_title, disabled_at, is_synthetic FROM avatar WHERE id = ?')
      .bind(body.avatarId)
      .first<{ id: string; user_id: string; status: string; napster_agent_id: string | null; napster_companion_id: string | null; photo_key: string | null; parent_title: string; disabled_at: number | null; is_synthetic: number }>();
    if (!a) throw apiError('NOT_FOUND', 'Not found');
    if (a.status !== 'approved' || !a.napster_agent_id) throw apiError('INVALID', 'Only an approved avatar can be used as a demo avatar.');
    if (a.disabled_at != null) throw apiError('INVALID', 'This avatar is switched off.');
    // Only the owner's (or staff's) own test avatars, never a family's face and voice (spec 7.6).
    if (a.is_synthetic === 1 || !(await isStaffUser(c.env, a.user_id))) {
      throw apiError('INVALID', "Only an avatar made with a staff account can be a demo avatar. A family's avatar can't be shared with daycares.");
    }
    const now = Date.now();
    const id = newId();
    const free = `NOT EXISTS (SELECT 1 FROM demo_avatar WHERE removed_at IS NULL AND napster_agent_id = ?)`;
    const results = await c.env.DB.batch([
      auditStmtIf(c.env, c.get('staff'), { action: 'demo_avatar.add', targetType: 'demo_avatar', targetId: id, reason: body.reason, details: { avatarId: a.id } }, now, free, [a.napster_agent_id]),
      c.env.DB
        .prepare(
          `INSERT INTO demo_avatar (id, source_avatar_id, napster_agent_id, napster_companion_id, photo_key, parent_title, added_at)
           SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${free}`,
        )
        .bind(id, a.id, a.napster_agent_id, a.napster_companion_id, a.photo_key, a.parent_title.trim() || 'Mom', now, a.napster_agent_id),
    ]);
    if (results[1]?.meta.changes !== 1) throw apiError('INVALID', 'That avatar is already in the demo library.');
    // Daycares whose demo was waiting for a library avatar get one now.
    await fillMissingDemoAvatars(c.env, now);
    return c.json({ id }, 201);
  });

  // Takes an avatar out of the library. Daycares that already have it keep their copy.
  r.delete('/owner/demo-avatars/:id', ownerOnly, async (c) => {
    const id = c.req.param('id');
    const body = ReasonBody.parse(await readJson(c));
    const live = `EXISTS (SELECT 1 FROM demo_avatar WHERE id = ? AND removed_at IS NULL)`;
    const now = Date.now();
    const results = await c.env.DB.batch([
      auditStmtIf(c.env, c.get('staff'), { action: 'demo_avatar.remove', targetType: 'demo_avatar', targetId: id, reason: body.reason, details: {} }, now, live, [id]),
      c.env.DB.prepare('UPDATE demo_avatar SET removed_at = ? WHERE id = ? AND removed_at IS NULL').bind(now, id),
    ]);
    if (results[1]?.meta.changes !== 1) throw apiError('NOT_FOUND', 'Not found');
    return c.json({ ok: true });
  });

  return r;
}
