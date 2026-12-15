import type { FamilyInviteView } from '@everthere/shared';
import type { Env } from '../env';
import { apiError } from '../http';
import { isParentOf, requireAdminOf } from '../auth/access';
import { sha256Hex } from '../lib/crypto';
import { newId } from '../lib/ids';
import { linkChildToDaycare } from '../routes/invites';
import { escapeHtml, type EmailMessage, type EmailSender } from './email';
import { requireApproved } from './daycares';
import { familyClassSql } from './daycareGate';
import { onFamilyJoined } from './referrals';

type E = Pick<Env, 'DB'>;

/** A family invite works for 30 days. */
export const FAMILY_INVITE_TTL_MS = 30 * 86_400_000;
/** A daycare may send this many new invites a day, and resend one invite this many times. */
export const MAX_INVITES_PER_DAY = 50;
export const MAX_RESENDS = 5;
const DAY_MS = 86_400_000;

/** 'cancelled' is the daycare's doing; 'declined' is the recipient saying "this wasn't meant for me". */
export type FamilyInviteStatus = 'sent' | 'opened' | 'joined' | 'cancelled' | 'declined';
export type { FamilyInviteView };

type InviteRow = {
  id: string;
  org_id: string;
  classroom_id: string | null;
  child_name: string;
  email_lc: string;
  token_hash: string;
  status: FamilyInviteStatus;
  sent_at: number;
  opened_at: number | null;
  joined_at: number | null;
  family_id: string | null;
  child_id: string | null;
  expires_at: number;
  resend_count: number;
};
const COLS = 'id, org_id, classroom_id, child_name, email_lc, token_hash, status, sent_at, opened_at, joined_at, family_id, child_id, expires_at, resend_count';

// ---- tokens and masking --------------------------------------------------------------------------------------

const toBase64Url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** A random link token (32 bytes, base64url) and the SHA-256 hex hash that is stored in its place. */
export async function newInviteToken(): Promise<{ token: string; hash: string }> {
  const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  return { token, hash: await sha256Hex(token) };
}

/** `parent@gmail.com` -> `p•••@gmail.com`. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '•••';
  return `${[...email.slice(0, at)][0]}•••${email.slice(at)}`;
}

const isLive = (r: Pick<InviteRow, 'status' | 'expires_at'>, now: number): boolean => (r.status === 'sent' || r.status === 'opened') && r.expires_at > now;

function view(r: InviteRow, now: number): FamilyInviteView {
  const status = (r.status === 'sent' || r.status === 'opened') && r.expires_at <= now ? 'expired' : r.status;
  return { id: r.id, emailMasked: maskEmail(r.email_lc), childName: r.child_name, classroomId: r.classroom_id, status, sentAt: r.sent_at, expiresAt: r.expires_at };
}

// ---- the email -----------------------------------------------------------------------------------------------

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

export function familyInviteEmail(env: Pick<Env, 'APP_LINK_HOST'>, a: { to: string; orgName: string; childName: string; token: string }): EmailMessage {
  if (!env.APP_LINK_HOST) throw new Error('APP_LINK_HOST is not set');
  const link = `https://${env.APP_LINK_HOST}/i/${a.token}`;
  const notMe = `https://${env.APP_LINK_HOST}/n/${a.token}`;
  const org = oneLine(a.orgName);
  const child = oneLine(a.childName);
  const text =
    `${org} invited you to connect ${child} on EverThere, where ${child} can see a familiar face from home during the day.\n\n` +
    `Open this link on your Android phone to join:\n${link}\n\n` +
    `The link works for 30 days and only with this email address.\n\n` +
    `This wasn't meant for me:\n${notMe}`;
  const html =
    `<p>${escapeHtml(org)} invited you to connect ${escapeHtml(child)} on EverThere, where ${escapeHtml(child)} can see a familiar face from home during the day.</p>` +
    `<p><a href="${escapeHtml(link)}">Open this link on your Android phone to join</a></p>` +
    `<p>The link works for 30 days and only with this email address.</p>` +
    `<p><a href="${escapeHtml(notMe)}">This wasn't meant for me</a></p>`;
  return { to: a.to, subject: `${org} invited you to EverThere`, text, html };
}

// ---- the daycare's side --------------------------------------------------------------------------------------

async function loadOrgName(env: E, orgId: string): Promise<string> {
  const o = await env.DB.prepare('SELECT name FROM org WHERE id = ?').bind(orgId).first<{ name: string }>();
  return o?.name ?? '';
}

const SEND_FAILED = "We couldn't send that email just now. Please try again in a few minutes.";

async function sendOrThrow(email: EmailSender, msg: EmailMessage): Promise<void> {
  try {
    await email.send(msg);
  } catch {
    // The reason is never logged: it can carry the address.
    throw apiError('INTERNAL', SEND_FAILED);
  }
}

/** Creates the invite row and emails the link. When the email can't be sent the invite is cancelled and an error thrown. */
async function createAndSend(
  env: Env,
  email: EmailSender,
  a: { orgId: string; email: string; childName: string; classroomId: string; now: number },
): Promise<InviteRow> {
  const sentToday = await env.DB
    .prepare(`SELECT COUNT(*) AS n FROM family_invite WHERE org_id = ? AND sent_at > ?`)
    .bind(a.orgId, a.now - DAY_MS)
    .first<{ n: number }>();
  if ((sentToday?.n ?? 0) >= MAX_INVITES_PER_DAY) throw apiError('RATE_LIMITED', "You've sent a lot of invites today. Please try again tomorrow.");

  const orgName = await loadOrgName(env, a.orgId);
  const { token, hash } = await newInviteToken();
  const message = familyInviteEmail(env, { to: a.email, orgName, childName: a.childName, token });
  const row: InviteRow = {
    id: newId(),
    org_id: a.orgId,
    classroom_id: a.classroomId,
    child_name: a.childName,
    email_lc: a.email,
    token_hash: hash,
    status: 'sent',
    sent_at: a.now,
    opened_at: null,
    joined_at: null,
    family_id: null,
    child_id: null,
    expires_at: a.now + FAMILY_INVITE_TTL_MS,
    resend_count: 0,
  };
  await env.DB
    .prepare(
      `INSERT INTO family_invite (id, org_id, classroom_id, child_name, email_lc, token_hash, status, sent_at, expires_at, resend_count)
       VALUES (?, ?, ?, ?, ?, ?, 'sent', ?, ?, 0)`,
    )
    .bind(row.id, row.org_id, row.classroom_id, row.child_name, row.email_lc, row.token_hash, row.sent_at, row.expires_at)
    .run();
  try {
    await sendOrThrow(email, message);
  } catch (e) {
    await env.DB.prepare(`UPDATE family_invite SET status = 'cancelled' WHERE id = ?`).bind(row.id).run();
    throw e;
  }
  return row;
}

async function assertClassroomOf(env: E, orgId: string, classroomId: string): Promise<void> {
  const cl = await env.DB.prepare('SELECT org_id FROM classroom WHERE id = ?').bind(classroomId).first<{ org_id: string }>();
  if (!cl || cl.org_id !== orgId) throw apiError('INVALID', "That classroom isn't part of this daycare.");
}

export async function createFamilyInvite(
  env: Env,
  email: EmailSender,
  userId: string,
  orgId: string,
  body: { email: string; childName: string; classroomId: string },
  now: number,
): Promise<FamilyInviteView> {
  await requireAdminOf(env, userId, orgId);
  await requireApproved(env, orgId);
  await assertClassroomOf(env, orgId, body.classroomId);
  const row = await createAndSend(env, email, { orgId, email: body.email, childName: body.childName, classroomId: body.classroomId, now });
  return view(row, now);
}

export async function listFamilyInvites(env: Env, userId: string, orgId: string, now: number): Promise<FamilyInviteView[]> {
  await requireAdminOf(env, userId, orgId);
  const { results } = await env.DB
    .prepare(`SELECT ${COLS} FROM family_invite WHERE org_id = ? AND status != 'cancelled' ORDER BY sent_at DESC, id`)
    .bind(orgId)
    .all<InviteRow>();
  // A joined family is "paying" on a paid plan that isn't a trial (or a current comp): the same rule as the roster.
  const paying = new Set<string>();
  if (results.some((r) => r.status === 'joined' && r.family_id != null)) {
    const { results: payingRows } = await env.DB
      .prepare(
        `SELECT gc.fid AS fid FROM ${familyClassSql('?1', '?2')} gc
         WHERE gc.cls = 'paying' AND gc.fid IN (SELECT family_id FROM family_invite WHERE org_id = ?2 AND status = 'joined' AND family_id IS NOT NULL)`,
      )
      .bind(now, orgId)
      .all<{ fid: string }>();
    for (const p of payingRows) paying.add(p.fid);
  }
  return results.map((r) => ({ ...view(r, now), ...(r.status === 'joined' ? { paying: r.family_id != null && paying.has(r.family_id) } : {}) }));
}

/** The invite, for a daycare admin of its org. Anyone else gets NOT_FOUND so ids don't leak. */
async function loadForAdmin(env: Env, userId: string, inviteId: string): Promise<InviteRow> {
  const row = await env.DB.prepare(`SELECT ${COLS} FROM family_invite WHERE id = ?`).bind(inviteId).first<InviteRow>();
  const notFound = apiError('NOT_FOUND', 'Invite not found');
  if (!row) throw notFound;
  try {
    await requireAdminOf(env, userId, row.org_id);
  } catch {
    throw notFound;
  }
  return row;
}

export async function resendFamilyInvite(env: Env, email: EmailSender, userId: string, inviteId: string, now: number): Promise<FamilyInviteView> {
  const row = await loadForAdmin(env, userId, inviteId);
  if (row.status !== 'sent' && row.status !== 'opened') throw apiError('INVALID', "This invite can't be sent again.");
  if (row.resend_count >= MAX_RESENDS) throw apiError('INVALID', "That's enough resends for this invite. Try changing the email instead.");
  await requireApproved(env, row.org_id);
  const { token, hash } = await newInviteToken();
  const message = familyInviteEmail(env, { to: row.email_lc, orgName: await loadOrgName(env, row.org_id), childName: row.child_name, token });
  const expiresAt = now + FAMILY_INVITE_TTL_MS;
  // The new link goes out first; the old one keeps working until the email is on its way.
  await sendOrThrow(email, message);
  const r = await env.DB
    .prepare(
      `UPDATE family_invite SET token_hash = ?, resend_count = resend_count + 1, expires_at = ?
       WHERE id = ? AND status IN ('sent', 'opened') AND resend_count = ?`,
    )
    .bind(hash, expiresAt, row.id, row.resend_count)
    .run();
  if (r.meta.changes !== 1) throw apiError('INVALID', "This invite can't be sent again.");
  return view({ ...row, token_hash: hash, resend_count: row.resend_count + 1, expires_at: expiresAt }, now);
}

/** Fixing the email: the old invite is cancelled and a new one (same child and classroom) goes to the new address. */
export async function changeFamilyInviteEmail(
  env: Env,
  email: EmailSender,
  userId: string,
  inviteId: string,
  newEmail: string,
  now: number,
): Promise<FamilyInviteView> {
  const old = await loadForAdmin(env, userId, inviteId);
  if (old.status !== 'sent' && old.status !== 'opened') throw apiError('INVALID', "This invite can't be changed.");
  await requireApproved(env, old.org_id);
  const room = old.classroom_id ? await env.DB.prepare('SELECT 1 FROM classroom WHERE id = ? AND org_id = ?').bind(old.classroom_id, old.org_id).first() : null;
  if (!room) throw apiError('INVALID', 'That classroom no longer exists.');
  const fresh = await createAndSend(env, email, {
    orgId: old.org_id,
    email: newEmail,
    childName: old.child_name,
    classroomId: old.classroom_id ?? '',
    now,
  });
  // Cancelled after the new email went out, so a failed send leaves the old invite working.
  const r = await env.DB
    .prepare(`UPDATE family_invite SET status = 'cancelled' WHERE id = ? AND status IN ('sent', 'opened')`)
    .bind(old.id)
    .run();
  if (r.meta.changes !== 1) {
    // The parent joined (or it was cancelled) in between: don't leave a second live invite for the same child.
    await env.DB.prepare(`UPDATE family_invite SET status = 'cancelled' WHERE id = ?`).bind(fresh.id).run();
    throw apiError('INVALID', "This invite can't be changed.");
  }
  return view(fresh, now);
}

export async function cancelFamilyInvite(env: Env, userId: string, inviteId: string, now: number): Promise<FamilyInviteView> {
  const row = await loadForAdmin(env, userId, inviteId);
  if (row.status === 'joined') throw apiError('INVALID', 'This family has already joined.');
  if (row.status !== 'sent' && row.status !== 'opened') return view(row, now);
  await env.DB.prepare(`UPDATE family_invite SET status = 'cancelled' WHERE id = ? AND status IN ('sent', 'opened')`).bind(row.id).run();
  return view({ ...row, status: 'cancelled' }, now);
}

// ---- the parent's side ---------------------------------------------------------------------------------------

const INVALID_INVITE = 'This invite is not valid. Ask the daycare to send a new one.';

async function orgIsOpen(env: E, orgId: string): Promise<boolean> {
  return (await env.DB.prepare(`SELECT 1 FROM org WHERE id = ? AND status = 'approved'`).bind(orgId).first()) != null;
}

/** Open invites for the parent's verified email (the safety net shown after sign-in). */
export async function myFamilyInvites(env: Env, verifiedEmail: string | null, now: number): Promise<{ id: string; orgName: string; childName: string }[]> {
  if (!verifiedEmail) return [];
  const { results } = await env.DB
    .prepare(
      `SELECT i.id AS id, o.name AS orgName, i.child_name AS childName
       FROM family_invite i JOIN org o ON o.id = i.org_id AND o.status = 'approved'
       WHERE i.email_lc = ? AND i.status IN ('sent', 'opened') AND i.expires_at > ?
       ORDER BY i.sent_at, i.id`,
    )
    .bind(verifiedEmail, now)
    .all<{ id: string; orgName: string; childName: string }>();
  return results;
}

/** What a token holder may see before signing in: who invited them for which child, and the masked address. */
export async function peekFamilyInvite(env: Env, token: string, now: number): Promise<{ orgName: string; childName: string; emailMasked: string }> {
  const row = await env.DB.prepare(`SELECT ${COLS} FROM family_invite WHERE token_hash = ?`).bind(await sha256Hex(token)).first<InviteRow>();
  if (!row || !isLive(row, now) || !(await orgIsOpen(env, row.org_id))) throw apiError('INVITE_INVALID', INVALID_INVITE);
  return { orgName: await loadOrgName(env, row.org_id), childName: row.child_name, emailMasked: maskEmail(row.email_lc) };
}

/** Same rule as POST /children: where consent is required, a parent with no child yet confirms they're the parent first. */
async function requireParentConsent(env: Env, userId: string): Promise<void> {
  if (env.REQUIRE_PARENT_CONSENT !== '1') return;
  const u = await env.DB.prepare('SELECT parent_consent_at FROM user WHERE id = ?').bind(userId).first<{ parent_consent_at: number | null }>();
  if (u?.parent_consent_at != null) return;
  const has = await env.DB
    .prepare('SELECT 1 AS x FROM child c JOIN family_member fm ON fm.family_id = c.family_id WHERE fm.user_id = ? LIMIT 1')
    .bind(userId)
    .first();
  if (!has) throw apiError('INVALID', "Please confirm you're the parent or guardian");
}

/**
 * The parent accepts an invite, by the emailed token or (safety net) by the invite's id. Their verified email must be
 * the invited one. Links the child to the daycare, closes the invite and records the referral.
 */
export async function acceptFamilyInvite(
  env: Env,
  userId: string,
  verifiedEmail: string | null,
  a: { token?: string; inviteId?: string; existingChildId?: string },
  now: number,
): Promise<{ familyId: string; childId: string; orgId: string; orgName: string }> {
  const byToken = a.token != null;
  const row = byToken
    ? await env.DB.prepare(`SELECT ${COLS} FROM family_invite WHERE token_hash = ?`).bind(await sha256Hex(a.token!)).first<InviteRow>()
    : await env.DB.prepare(`SELECT ${COLS} FROM family_invite WHERE id = ?`).bind(a.inviteId!).first<InviteRow>();
  if (!row || !isLive(row, now)) throw apiError('INVITE_INVALID', INVALID_INVITE);
  if (verifiedEmail !== row.email_lc) {
    // An invite id alone never reveals anything about the invite, not even a masked address.
    if (!byToken) throw apiError('INVITE_INVALID', INVALID_INVITE);
    throw apiError('INVITE_WRONG_EMAIL', `This invite was sent to ${maskEmail(row.email_lc)}. Sign in with that email to accept it.`);
  }
  if (!(await orgIsOpen(env, row.org_id))) throw apiError('INVITE_INVALID', INVALID_INVITE);
  if (a.existingChildId && !(await isParentOf(env, userId, a.existingChildId))) throw apiError('INVALID', 'That child is not in your family.');
  await requireParentConsent(env, userId);

  const org = await env.DB.prepare('SELECT name, timezone FROM org WHERE id = ?').bind(row.org_id).first<{ name: string; timezone: string }>();
  const classroom = row.classroom_id
    ? await env.DB.prepare('SELECT id FROM classroom WHERE id = ? AND org_id = ?').bind(row.classroom_id, row.org_id).first()
    : null;
  if (!org || !classroom) throw apiError('INVITE_INVALID', INVALID_INVITE);

  // Every statement carries "this invite is still open", so a second tap or a racing request changes nothing.
  const open = `status IN ('sent', 'opened') AND expires_at > ?`;
  const linked = await linkChildToDaycare(
    env,
    { userId, orgId: row.org_id, classroomId: row.classroom_id!, childName: row.child_name, existingChildId: a.existingChildId, timezone: org.timezone, now },
    {
      guard: { sql: `EXISTS (SELECT 1 FROM family_invite WHERE id = ? AND ${open})`, binds: [row.id, now] },
      // The roster lists enrollments, so the joined child gets one (linked from the start).
      enrollmentSource: `invite:${row.id}`,
      // The invite closes first, then the referral (written only if this request just closed it), all in one batch.
      finish: (r) => [
        env.DB
          .prepare(`UPDATE family_invite SET status = 'joined', joined_at = ?, family_id = ?, child_id = ? WHERE id = ? AND ${open}`)
          .bind(now, r.familyId, r.childId, row.id, now),
        onFamilyJoined(env, { familyId: r.familyId, orgId: row.org_id, inviteId: row.id, hadPlan: r.hadPlan, now }),
      ],
    },
  );
  if (linked.finishChanges !== 1) throw apiError('INVITE_INVALID', INVALID_INVITE);
  return { familyId: linked.familyId, childId: linked.childId, orgId: row.org_id, orgName: org.name };
}

// ---- the emailed link ----------------------------------------------------------------------------------------

export type LinkOutcome = { kind: 'expired' } | { kind: 'open' } | { kind: 'cancelled' };

/** The parent opened the link: marks the invite opened (once). */
export async function openFamilyInvite(env: E, token: string, now: number): Promise<LinkOutcome> {
  const hash = await sha256Hex(token);
  const row = await env.DB.prepare('SELECT id, status, expires_at FROM family_invite WHERE token_hash = ?').bind(hash).first<Pick<InviteRow, 'id' | 'status' | 'expires_at'>>();
  if (!row || !isLive(row, now)) return { kind: 'expired' };
  if (row.status === 'sent') {
    await env.DB.prepare(`UPDATE family_invite SET status = 'opened', opened_at = ? WHERE id = ? AND status = 'sent'`).bind(now, row.id).run();
  }
  return { kind: 'open' };
}

/** "This wasn't meant for me" (confirmed by the recipient): declines a still-open invite. */
export async function declineFamilyInviteByToken(env: E, token: string, now: number): Promise<LinkOutcome> {
  const r = await env.DB
    .prepare(`UPDATE family_invite SET status = 'declined' WHERE token_hash = ? AND status IN ('sent', 'opened') AND expires_at > ?`)
    .bind(await sha256Hex(token), now)
    .run();
  return { kind: r.meta.changes === 1 ? 'cancelled' : 'expired' };
}

/** True when the token is a live (sent or opened, unexpired) family invite. Changes nothing. */
export async function isLiveFamilyInviteToken(env: E, token: string, now: number): Promise<boolean> {
  const row = await env.DB.prepare('SELECT status, expires_at FROM family_invite WHERE token_hash = ?').bind(await sha256Hex(token)).first<Pick<InviteRow, 'status' | 'expires_at'>>();
  return row != null && isLive(row, now);
}

/** A director link's token is live when it has an unused, unexpired director invite. */
export async function isLiveDirectorToken(env: E, token: string, now: number): Promise<boolean> {
  const row = await env.DB
    .prepare(`SELECT 1 FROM invite_code WHERE code = ? AND type = 'director' AND used_at IS NULL AND expires_at > ?`)
    .bind(await sha256Hex(token), now)
    .first();
  return row != null;
}
