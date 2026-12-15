import type { Env } from '../env';
import type { Staff } from './audit';

const parseList = (v: string | undefined): string[] =>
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

/** Audit rows never hold an email: a staff member is identified by a short hash of it. */
export async function staffTargetId(email: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email.trim().toLowerCase()));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}
