import type { Env } from '../env';
import { apiError } from '../http';
import { sha256Hex } from '../lib/crypto';
import { newId } from '../lib/ids';
import { auditStmtIf, type Staff } from '../owner/audit';
import { escapeHtml, type EmailMessage, type EmailSender } from './email';
import type { PushSender } from './notify';
import type { VerifiedEmailFetcher } from '../auth/clerkAdmin';
import { recordOps } from './ops';

type E = Pick<Env, 'DB'>;
export type OrgStatus = 'pending' | 'approved' | 'rejected' | 'suspended';

/** A daycare's registration state: whether it may invite families and start calls. */
async function orgStatus(env: E, orgId: string): Promise<OrgStatus | null> {
  const row = await env.DB.prepare('SELECT status FROM org WHERE id = ?').bind(orgId).first<{ status: OrgStatus }>();
  return row?.status ?? null;
}

/** Inviting families needs an approved daycare (rooms and staff can be set up while waiting). */
export async function requireApproved(env: E, orgId: string): Promise<void> {
  const status = await orgStatus(env, orgId);
  if (status === 'approved') return;
  const message =
    status === 'rejected'
      ? "This daycare wasn't approved."
      : status === 'suspended'
        ? 'This daycare is paused right now.'
        : "This daycare is waiting for approval. You can invite families once it's approved.";
  throw apiError('DAYCARE_NOT_APPROVED', message);
}

// ---- owner state changes -------------------------------------------------------------------------------------

type OrgRow = { id: string; name: string; status: OrgStatus; director_name: string | null; director_email: string | null };

async function loadOrg(env: E, orgId: string): Promise<OrgRow> {
  const org = await env.DB
    .prepare('SELECT id, name, status, director_name, director_email FROM org WHERE id = ?')
    .bind(orgId)
    .first<OrgRow>();
  if (!org) throw apiError('NOT_FOUND', 'Not found');
  return org;
}
export { loadOrg as loadDaycare };

/**
 * Moves the org from one of `from` to `to`, with its audit row, in one batch. The audit row and the update both
 * depend on the status still being one of `from`, so a racing change leaves neither behind.
 */
async function transition(
  env: E,
  org: OrgRow,
  actor: Staff,
  a: { action: string; from: OrgStatus[]; to: OrgStatus; reason: string; set?: string; binds?: unknown[]; details?: Record<string, string | number | boolean | null> },
  now: number,
): Promise<void> {
  const inFrom = `EXISTS (SELECT 1 FROM org WHERE id = ? AND status IN (${a.from.map(() => '?').join(',')}))`;
  const results = await env.DB.batch([
    auditStmtIf(env, actor, { action: a.action, targetType: 'org', targetId: org.id, reason: a.reason, details: a.details ?? {} }, now, inFrom, [org.id, ...a.from]),
    env.DB
      .prepare(`UPDATE org SET status = ?${a.set ? `, ${a.set}` : ''} WHERE id = ? AND status IN (${a.from.map(() => '?').join(',')})`)
      .bind(a.to, ...(a.binds ?? []), org.id, ...a.from),
  ]);
  if (results[1]?.meta.changes !== 1) throw apiError('INVALID', 'This daycare was just changed by someone else. Reload and try again.');
}

export type ApproveDeps = {
  email: EmailSender;
  push: PushSender;
  /** Creates the daycare's demo world (Task 18). A failure is recorded and never undoes the approval. */
  demo: (orgId: string) => Promise<void>;
  /** An admin's verified sign-in email (Clerk), or null: the "approved" email never goes to an unverified address. */
  verifiedEmail: VerifiedEmailFetcher;
};

export async function approveDaycare(env: Env, orgId: string, actor: Staff, reason: string, now: number, deps: ApproveDeps): Promise<void> {
  const org = await loadOrg(env, orgId);
  if (org.status === 'approved') throw apiError('INVALID', 'This daycare is already approved.');
  if (org.status === 'suspended') throw apiError('INVALID', 'This daycare is suspended. Unsuspend it instead.');
  await transition(
    env,
    org,
    actor,
    { action: 'daycare.approve', from: ['pending', 'rejected'], to: 'approved', reason, set: 'approved_at = ?, approved_by = ?, rejected_reason = NULL', binds: [now, actor.email] },
    now,
  );

  // The approval is done and audited; none of what follows can undo it.
  try {
    const { results } = await env.DB.prepare(`SELECT user_id FROM org_member WHERE org_id = ? AND role = 'admin'`).bind(orgId).all<{ user_id: string }>();
    if (results.length) {
      await deps.push(env, results.map((r) => r.user_id), {
        title: 'Your daycare is approved',
        body: `${org.name} can now invite families.`,
        data: { route: '/admin', kind: 'daycare_approved', orgId },
      });
    }
  } catch (e) {
    await recordOps(env, { source: 'fcm', kind: 'send_failed', detail: `daycare approved: ${e instanceof Error ? e.name : 'error'}` });
  }
  // The director's address when we have one (owner-created daycares); self-signups don't, so the admins' accounts get it.
  let recipients: string[] = [];
  try {
    recipients = org.director_email ? [org.director_email] : await adminEmails(env, orgId, deps.verifiedEmail);
  } catch (e) {
    await recordOps(env, { source: 'email', kind: 'send_failed', detail: `daycare approved: ${e instanceof Error ? e.name : 'error'}` });
  }
  for (const to of recipients) {
    try {
      await deps.email.send(approvedEmail(env, org, to));
    } catch (e) {
      await recordOps(env, { source: 'email', kind: 'send_failed', detail: `daycare approved: ${e instanceof Error ? e.message : 'error'}` });
    }
  }
  try {
    await deps.demo(orgId);
  } catch (e) {
    await recordOps(env, { source: 'api', kind: 'demo_setup_failed', detail: e instanceof Error ? e.name : 'error' });
  }
}

/** The admins' verified sign-in emails (an admin without one is skipped), each once. */
async function adminEmails(env: E, orgId: string, verifiedEmail: VerifiedEmailFetcher): Promise<string[]> {
  const { results } = await env.DB
    .prepare(`SELECT user_id FROM org_member WHERE org_id = ? AND role = 'admin' ORDER BY user_id`)
    .bind(orgId)
    .all<{ user_id: string }>();
  const out = new Set<string>();
  for (const r of results) {
    const email = await verifiedEmail(r.user_id);
    if (email) out.add(email.trim().toLowerCase());
  }
  return [...out].sort();
}

function approvedEmail(env: Pick<Env, 'SUPPORT_EMAIL'>, org: OrgRow, to: string): EmailMessage {
  const hello = org.director_name?.trim() ? `Hello ${org.director_name.trim()},` : 'Hello,';
  const help = env.SUPPORT_EMAIL ? `\n\nQuestions? Write to ${env.SUPPORT_EMAIL}.` : '';
  const text = `${hello}\n\nGood news: ${org.name} is approved on EverThere. Open the app to invite your families.${help}`;
  const htmlHelp = env.SUPPORT_EMAIL ? `<p>Questions? Write to ${escapeHtml(env.SUPPORT_EMAIL)}.</p>` : '';
  return {
    to,
    subject: `${org.name} is approved on EverThere`,
    text,
    html: `<p>${escapeHtml(hello)}</p><p>Good news: ${escapeHtml(org.name)} is approved on EverThere. Open the app to invite your families.</p>${htmlHelp}`,
  };
}

/** Rejects a pending daycare. `publicReason` is what the daycare sees; the audit row holds only the staff reason. */
export async function rejectDaycare(env: E, orgId: string, actor: Staff, reason: string, publicReason: string, now: number): Promise<void> {
  const org = await loadOrg(env, orgId);
  if (org.status !== 'pending') throw apiError('INVALID', 'Only a daycare that is waiting for approval can be rejected.');
  await transition(env, org, actor, { action: 'daycare.reject', from: ['pending'], to: 'rejected', reason, set: 'rejected_reason = ?', binds: [publicReason.trim()] }, now);
}

export async function suspendDaycare(env: E, orgId: string, actor: Staff, reason: string, now: number): Promise<void> {
  const org = await loadOrg(env, orgId);
  if (org.status !== 'approved') throw apiError('INVALID', 'Only an approved daycare can be suspended.');
  await transition(env, org, actor, { action: 'daycare.suspend', from: ['approved'], to: 'suspended', reason }, now);
}

export async function unsuspendDaycare(env: E, orgId: string, actor: Staff, reason: string, now: number): Promise<void> {
  const org = await loadOrg(env, orgId);
  if (org.status !== 'suspended') throw apiError('INVALID', 'This daycare is not suspended.');
  await transition(env, org, actor, { action: 'daycare.unsuspend', from: ['suspended'], to: 'approved', reason }, now);
}

// ---- director invite -----------------------------------------------------------------------------------------

/** A director invite works for 30 days (the family-invite lifetime), longer than a 7-day code. */
export const DIRECTOR_INVITE_TTL_MS = 30 * 86_400_000;

const randomToken = (): string => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Expires every unused director invite of the org (so an old link stops working). */
export const expireDirectorInvites = (env: E, orgId: string, now: number): D1PreparedStatement =>
  env.DB
    .prepare(`UPDATE invite_code SET expires_at = ? WHERE type = 'director' AND used_at IS NULL AND expires_at > ? AND json_extract(payload, '$.orgId') = ?`)
    .bind(now, now, orgId);

/** The invite row for a daycare's director. Only the token's hash is stored (in `code`); the token goes in the email. */
export async function directorInvite(env: E, orgId: string, emailLc: string, now: number): Promise<{ token: string; stmt: D1PreparedStatement }> {
  const token = randomToken();
  const stmt = env.DB
    .prepare(`INSERT INTO invite_code (code, type, payload, created_by, expires_at) VALUES (?, 'director', ?, 'owner', ?)`)
    .bind(await sha256Hex(token), JSON.stringify({ orgId, emailLc }), now + DIRECTOR_INVITE_TTL_MS);
  return { token, stmt };
}

export function directorInviteEmail(env: Pick<Env, 'APP_LINK_HOST'>, a: { to: string; directorName: string; orgName: string; token: string }): EmailMessage {
  if (!env.APP_LINK_HOST) throw new Error('APP_LINK_HOST is not set');
  const link = `https://${env.APP_LINK_HOST}/i/d/${a.token}`;
  const text =
    `Hello ${a.directorName},\n\n` +
    `You've been invited to run ${a.orgName} on EverThere, where children can see a familiar face from home during their day.\n\n` +
    `Open this link on your phone to get started:\n${link}\n\n` +
    `The link works for 30 days and only with this email address. If you weren't expecting it, you can ignore this email.`;
  const html =
    `<p>Hello ${escapeHtml(a.directorName)},</p>` +
    `<p>You've been invited to run ${escapeHtml(a.orgName)} on EverThere, where children can see a familiar face from home during their day.</p>` +
    `<p><a href="${escapeHtml(link)}">Open this link on your phone to get started</a></p>` +
    `<p>The link works for 30 days and only with this email address. If you weren't expecting it, you can ignore this email.</p>`;
  return { to: a.to, subject: `You're invited to run ${a.orgName} on EverThere`, text, html };
}

/**
 * Accepts a director invite: the signed-in user's verified email must be the invited one. Makes them an admin of the
 * daycare and spends the invite, in one batch guarded by this request's claim on the invite.
 */
export async function acceptDirectorInvite(
  env: E,
  userId: string,
  token: string,
  verifiedEmail: string | null,
  now: number,
): Promise<{ orgId: string }> {
  const code = await sha256Hex(token);
  const row = await env.DB
    .prepare(`SELECT payload, expires_at, used_at FROM invite_code WHERE code = ? AND type = 'director'`)
    .bind(code)
    .first<{ payload: string; expires_at: number; used_at: number | null }>();
  if (!row || row.used_at != null || row.expires_at <= now) throw apiError('INVITE_INVALID', 'This invite is not valid. Ask for a new one.');
  let data: { orgId?: unknown; emailLc?: unknown } = {};
  try {
    data = JSON.parse(row.payload);
  } catch {
    throw apiError('INVITE_INVALID', 'This invite is not valid. Ask for a new one.');
  }
  const orgId = String(data.orgId ?? '');
  const emailLc = String(data.emailLc ?? '');
  if (!verifiedEmail || verifiedEmail.trim().toLowerCase() !== emailLc) {
    throw apiError('INVITE_WRONG_EMAIL', 'This invite was sent to a different email address. Sign in with the email it was sent to.');
  }
  const nonce = newId();
  const results = await env.DB.batch([
    env.DB
      .prepare(`UPDATE invite_code SET used_by = ?, used_at = ?, claim_nonce = ? WHERE code = ? AND used_at IS NULL AND expires_at > ?`)
      .bind(userId, now, nonce, code, now),
    env.DB
      .prepare(
        `INSERT INTO org_member (org_id, user_id, role)
         SELECT ?, ?, 'admin' WHERE EXISTS (SELECT 1 FROM invite_code WHERE code = ? AND claim_nonce = ?)
         ON CONFLICT (org_id, user_id) DO UPDATE SET role = 'admin'`,
      )
      .bind(orgId, userId, code, nonce),
  ]);
  if (results[0]?.meta.changes !== 1) throw apiError('INVITE_INVALID', 'This invite is not valid. Ask for a new one.');
  return { orgId };
}
