import type { Env } from '../env';
import type { Staff } from './audit';

/** The OWNER_EMAILS list (or any comma-separated list of emails), trimmed and lower-cased. */
export const parseList = (v: string | undefined): string[] =>
  (v ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

/** The staff member behind a verified email, or null. OWNER_EMAILS are always owners; others come from owner_staff. */
export async function resolveStaff(env: Pick<Env, 'DB' | 'OWNER_EMAILS'>, email: string): Promise<Staff | null> {
  const e = email.trim().toLowerCase();
  if (parseList(env.OWNER_EMAILS).includes(e)) return { email: e, role: 'owner' };
  const row = await env.DB
    .prepare('SELECT role FROM owner_staff WHERE email = ? AND removed_at IS NULL')
    .bind(e)
    .first<{ role: Staff['role'] }>();
  return row ? { email: e, role: row.role } : null;
}

/**
 * True when the user account belongs to console staff: its email is in OWNER_EMAILS or has an active owner_staff row
 * (the same rule as resolveStaff). Only staff accounts' avatars may go in the demo library (stock-photo avatars the
 * owner makes with their own test account), never a customer's.
 */
export async function isStaffUser(env: Pick<Env, 'DB' | 'OWNER_EMAILS'>, userId: string): Promise<boolean> {
  const u = await env.DB.prepare('SELECT email FROM user WHERE id = ?').bind(userId).first<{ email: string | null }>();
  return !!u?.email?.trim() && (await resolveStaff(env, u.email)) !== null;
}

/** Audit rows never hold an email: a staff member is identified by a short hash of it. */
export async function staffTargetId(email: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email.trim().toLowerCase()));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}
