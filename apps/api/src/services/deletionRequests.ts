// Deletion requests: a person asking us to erase their family's data. In-app deletions are logged automatically;
// email requests are logged by the owner and carried out from the console. Once a request is finished the address is
// replaced by its SHA-256 hash, so the log never keeps an email for someone whose account is gone.
import type { Env } from '../env';
import { sha256Hex } from '../lib/crypto';
import { newId } from '../lib/ids';

export const DELETION_DAYS = 30;
export const DELETION_DUE_MS = DELETION_DAYS * 86_400_000;
export const REQUEST_STATUSES = ['open', 'done', 'refused'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export type DeletionRequestRow = {
  id: string;
  received_at: number;
  channel: string;
  requester_email: string | null;
  family_id: string | null;
  status: RequestStatus;
  due_at: number | null;
  completed_at: number | null;
  note: string | null;
  erase_user_ids: string | null;
};

export const normalizeEmail = (email: string): string => email.trim().toLowerCase();
export const hashEmail = (email: string): Promise<string> => sha256Hex(normalizeEmail(email));

/** A person erased their own account in the app: a finished request, with only the hash of their address. */
export async function logInAppDeletion(env: Pick<Env, 'DB'>, email: string, now: number): Promise<void> {
  await env.DB
    .prepare(
      `INSERT INTO deletion_request (id, received_at, channel, requester_email, family_id, status, due_at, completed_at, note)
       VALUES (?, ?, 'in_app', ?, NULL, 'done', NULL, ?, NULL)`,
    )
    .bind(newId(), now, await hashEmail(email), now)
    .run();
}

/** The parents of a family, oldest account first. */
export async function parentIds(env: Pick<Env, 'DB'>, familyId: string): Promise<string[]> {
  const { results } = await env.DB
    .prepare('SELECT u.id FROM family_member fm JOIN user u ON u.id = fm.user_id WHERE fm.family_id = ? ORDER BY u.created_at, u.id')
    .bind(familyId)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

/** The family of the parent who signs in with this address, if any. */
export async function familyIdForEmail(env: Pick<Env, 'DB'>, email: string): Promise<string | null> {
  const row = await env.DB
    .prepare(
      `SELECT fm.family_id FROM user u JOIN family_member fm ON fm.user_id = u.id
       WHERE lower(trim(u.email)) = ? ORDER BY u.created_at, u.id, fm.family_id LIMIT 1`,
    )
    .bind(normalizeEmail(email))
    .first<{ family_id: string }>();
  return row?.family_id ?? null;
}
