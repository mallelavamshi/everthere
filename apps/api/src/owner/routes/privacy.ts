// Owner privacy tools: consent records, a family's data export, deletion requests and the recording cleanup.
import { Hono } from 'hono';
import { z } from 'zod';
import { ConfirmedReasonBody } from '@everthere/shared';
import type { Env } from '../../env';
import { apiError, readJson } from '../../http';
import { clerkAdmin as defaultClerkAdmin, type ClerkAdmin } from '../../auth/clerkAdmin';
import { napster as makeNapster } from '../../napster/client';
import { defaultNapsterDeleteSession, type NapsterSessionDeleter } from '../../napster/sessions';
import { newId } from '../../lib/ids';
import { candidateRows, deleteCandidates, rawRecordingCounts } from '../../services/cleanup';
import {
  DELETION_DUE_MS,
  REQUEST_STATUSES,
  familyIdForEmail,
  hashEmail,
  normalizeEmail,
  parentIds,
  type DeletionRequestRow,
} from '../../services/deletionRequests';
import { defaultAuthUserDeleter, eraseAccount, type AuthUserDeleter, type AvatarDeleter } from '../../services/erase';
import { buildFamilyExport } from '../../services/exports';
import { auditedBatch } from '../audit';
import { requireConfirm } from '../confirm';
import { requireRole, type OwnerAppEnv } from '../roles';
import { familyConfirmEmail } from './families';

const LIST_LIMIT = 500;
const CONSENT_LIMIT = 200;
const CLEANUP_JOB = 'findCleanupCandidates';

const Reason = z.string().trim().min(5).max(500);
const Email = z.string().trim().toLowerCase().email().max(254);

const CreateBody = z.object({
  receivedAt: z.number().int().positive(),
  channel: z.enum(['email', 'other']),
  requesterEmail: Email,
  familyId: z.string().trim().min(1).max(100).optional(),
  note: z.string().trim().max(1000).optional(),
  reason: Reason,
});
/** The carry-out confirmation is `DELETE <email>`, which can be longer than the usual 254-character field. */
const CarryOutBody = z.object({ reason: Reason, confirm: z.string().max(300).optional() });
const RefuseBody = z.object({ reason: Reason, note: z.string().trim().max(1000).optional() });
const CleanupDeleteBody = ConfirmedReasonBody.extend({ keys: z.array(z.string().min(1).max(1024)).min(1).max(500) });

export type PrivacyOptions = {
  clerkAdmin?: ClerkAdmin;
  napster?: AvatarDeleter;
  napsterDeleteSession?: NapsterSessionDeleter;
  deleteAuthUser?: AuthUserDeleter;
};

const view = (r: DeletionRequestRow, now: number) => ({
  id: r.id,
  receivedAt: r.received_at,
  channel: r.channel,
  // The address is only kept while the request is open; afterwards the row holds just its hash.
  requesterEmail: r.status === 'open' ? r.requester_email : null,
  familyId: r.family_id,
  status: r.status,
  dueAt: r.due_at,
  completedAt: r.completed_at,
  note: r.note,
  overdue: r.status === 'open' && r.due_at != null && r.due_at < now,
});

export function privacyRoutes(opts: PrivacyOptions = {}) {
  const r = new Hono<OwnerAppEnv>();
  const ownerOnly = requireRole('owner');

  const loadRequest = async (env: Env, id: string): Promise<DeletionRequestRow> => {
    const row = await env.DB.prepare('SELECT * FROM deletion_request WHERE id = ?').bind(id).first<DeletionRequestRow>();
    if (!row) throw apiError('NOT_FOUND', 'Not found');
    if (row.status !== 'open') throw apiError('INVALID', 'This request has already been dealt with.');
    return row;
  };

  // ---- consent -------------------------------------------------------------------------------------------------

  r.get('/owner/privacy/consent', ownerOnly, async (c) => {
    const required = c.env.REQUIRE_PARENT_CONSENT === '1';
    if (!required) return c.json({ required, families: [] });
    const { results: fams } = await c.env.DB
      .prepare(
        `SELECT f.id, f.created_at, (SELECT COUNT(*) FROM child k WHERE k.family_id = f.id) AS children FROM family f
         WHERE EXISTS (SELECT 1 FROM child k WHERE k.family_id = f.id)
           AND NOT EXISTS (SELECT 1 FROM family_member fm JOIN user u ON u.id = fm.user_id WHERE fm.family_id = f.id AND u.parent_consent_at IS NOT NULL)
         ORDER BY f.created_at, f.id LIMIT ?`,
      )
      .bind(CONSENT_LIMIT)
      .all<{ id: string; created_at: number; children: number }>();
    const families = await Promise.all(
      fams.map(async (f) => {
        const [parents, avatars] = await Promise.all([
          c.env.DB
            .prepare(
              `SELECT u.id, u.email, u.parent_consent_at FROM family_member fm JOIN user u ON u.id = fm.user_id
               WHERE fm.family_id = ? ORDER BY u.created_at, u.id`,
            )
            .bind(f.id)
            .all<{ id: string; email: string; parent_consent_at: number | null }>(),
          c.env.DB
            .prepare(
              `SELECT a.id, a.user_id, a.consent_name, a.consent_at FROM avatar a
               WHERE a.user_id IN (SELECT user_id FROM family_member WHERE family_id = ?) ORDER BY a.created_at, a.id`,
            )
            .bind(f.id)
            .all<{ id: string; user_id: string; consent_name: string | null; consent_at: number | null }>(),
        ]);
        return {
          familyId: f.id,
          createdAt: f.created_at,
          children: f.children,
          parents: parents.results.map((p) => ({ id: p.id, email: p.email, parentConsentAt: p.parent_consent_at })),
          avatars: avatars.results.map((a) => ({ id: a.id, userId: a.user_id, consentName: a.consent_name, consentAt: a.consent_at })),
        };
      }),
    );
    return c.json({ required, families });
  });

  // ---- export --------------------------------------------------------------------------------------------------

  r.post('/owner/families/:id/export', ownerOnly, async (c) => {
    const id = c.req.param('id');
    const body = ConfirmedReasonBody.parse(await readJson(c));
    if (!(await c.env.DB.prepare('SELECT 1 FROM family WHERE id = ?').bind(id).first())) throw apiError('NOT_FOUND', 'Not found');
    requireConfirm(body.confirm, await familyConfirmEmail(c.env, id));
    const now = Date.now();
    const data = await buildFamilyExport(c.env, id, now);
    await auditedBatch(c.env, c.get('staff'), { action: 'family.export', targetType: 'family', targetId: id, reason: body.reason, details: {} }, [], now);
    c.header('Content-Disposition', `attachment; filename="everthere-family-${id.replace(/[^A-Za-z0-9._-]/g, '_')}.json"`);
    c.header('Cache-Control', 'no-store');
    return c.json(data);
  });

  // ---- deletion requests ---------------------------------------------------------------------------------------

  r.get('/owner/deletion-requests', ownerOnly, async (c) => {
    const status = c.req.query('status');
    if (status !== undefined && !(REQUEST_STATUSES as readonly string[]).includes(status)) throw apiError('INVALID', 'Unknown status');
    const { results } = await c.env.DB
      .prepare(`SELECT * FROM deletion_request WHERE (?1 IS NULL OR status = ?1) ORDER BY received_at DESC, id LIMIT ${LIST_LIMIT}`)
      .bind(status ?? null)
      .all<DeletionRequestRow>();
    const now = Date.now();
    return c.json({ requests: results.map((row) => view(row, now)) });
  });

  r.post('/owner/deletion-requests', ownerOnly, async (c) => {
    const body = CreateBody.parse(await readJson(c));
    const now = Date.now();
    if (body.receivedAt > now + 60_000) throw apiError('INVALID', 'The date received cannot be in the future.');
    if (body.familyId && !(await c.env.DB.prepare('SELECT 1 FROM family WHERE id = ?').bind(body.familyId).first())) {
      throw apiError('INVALID', "We couldn't find that family.");
    }
    const id = newId();
    await auditedBatch(
      c.env,
      c.get('staff'),
      { action: 'deletion_request.create', targetType: 'deletion_request', targetId: id, reason: body.reason, details: { channel: body.channel } },
      [
        c.env.DB
          .prepare(
            `INSERT INTO deletion_request (id, received_at, channel, requester_email, family_id, status, due_at, completed_at, note)
             VALUES (?, ?, ?, ?, ?, 'open', ?, NULL, ?)`,
          )
          .bind(id, body.receivedAt, body.channel, normalizeEmail(body.requesterEmail), body.familyId ?? null, body.receivedAt + DELETION_DUE_MS, body.note || null),
      ],
      now,
    );
    return c.json({ id });
  });

  r.post('/owner/deletion-requests/:id/carry-out', ownerOnly, async (c) => {
    const body = CarryOutBody.parse(await readJson(c));
    const req = await loadRequest(c.env, c.req.param('id'));
    const email = req.requester_email;
    if (!email) throw apiError('INVALID', "This request has no email address to confirm with.");
    requireConfirm(body.confirm, `DELETE ${email}`);
    const staff = c.get('staff');

    // First attempt: decide who is erased and write that down (with an audit row) before anything is deleted.
    let ids: string[] = req.erase_user_ids ? (JSON.parse(req.erase_user_ids) as string[]) : [];
    if (ids.length === 0) {
      const familyId = req.family_id ?? (await familyIdForEmail(c.env, email));
      ids = familyId ? await parentIds(c.env, familyId) : [];
      if (!familyId || ids.length === 0) {
        throw apiError('INVALID', req.family_id ? "We couldn't find an account for that family." : "We couldn't find an account for that email.");
      }
      if (req.family_id) {
        const { results } = await c.env.DB
          .prepare(`SELECT 1 AS x FROM family_member fm JOIN user u ON u.id = fm.user_id WHERE fm.family_id = ? AND lower(trim(u.email)) = ?`)
          .bind(familyId, email)
          .all();
        if (results.length === 0) throw apiError('INVALID', "That email isn't a parent in this family.");
      }
      const demo = await c.env.DB
        .prepare('SELECT 1 AS x FROM user WHERE is_demo = 1 AND id IN (SELECT value FROM json_each(?)) LIMIT 1')
        .bind(JSON.stringify(ids))
        .first();
      if (demo) throw apiError('INVALID', "Demo accounts can't be erased.");
      await auditedBatch(
        c.env,
        staff,
        { action: 'deletion_request.carry_out_started', targetType: 'deletion_request', targetId: req.id, reason: body.reason, details: { parents: ids.length } },
        [
          c.env.DB
            .prepare(`UPDATE deletion_request SET erase_user_ids = ?, family_id = ? WHERE id = ? AND status = 'open'`)
            .bind(JSON.stringify(ids), familyId, req.id),
        ],
      );
    }

    // The same steps as a person deleting their own account. A failure stops here and the request stays open; a
    // retry carries on from the stored list (a parent already erased only needs the sign-in account removed).
    const deps = {
      deleteRemoteSession: opts.napsterDeleteSession ?? defaultNapsterDeleteSession(c.env),
      avatarNapster: opts.napster ?? makeNapster(c.env.NAPSTER_API_KEY),
      deleteAuthUser: opts.deleteAuthUser ?? defaultAuthUserDeleter(c.env),
      clerkAdmin: opts.clerkAdmin ?? defaultClerkAdmin(c.env),
    };
    for (const userId of ids) {
      if (await c.env.DB.prepare('SELECT 1 AS x FROM user WHERE id = ?').bind(userId).first()) await eraseAccount(c.env, userId, deps);
      else await deps.deleteAuthUser(userId);
    }

    const now = Date.now();
    await auditedBatch(
      c.env,
      staff,
      { action: 'deletion_request.carry_out', targetType: 'deletion_request', targetId: req.id, reason: body.reason, details: { parents: ids.length } },
      [
        c.env.DB
          .prepare(`UPDATE deletion_request SET status = 'done', completed_at = ?, requester_email = ? WHERE id = ? AND status = 'open'`)
          .bind(now, await hashEmail(email), req.id),
      ],
      now,
    );
    return c.json({ ok: true });
  });

  r.post('/owner/deletion-requests/:id/refuse', ownerOnly, async (c) => {
    const body = RefuseBody.parse(await readJson(c));
    const req = await loadRequest(c.env, c.req.param('id'));
    const now = Date.now();
    await auditedBatch(
      c.env,
      c.get('staff'),
      { action: 'deletion_request.refuse', targetType: 'deletion_request', targetId: req.id, reason: body.reason, details: {} },
      [
        c.env.DB
          .prepare(`UPDATE deletion_request SET status = 'refused', completed_at = ?, requester_email = ?, note = COALESCE(?, note) WHERE id = ?`)
          .bind(now, await hashEmail(req.requester_email ?? ''), body.note || null, req.id),
      ],
      now,
    );
    return c.json({ ok: true });
  });

  // ---- recording cleanup ---------------------------------------------------------------------------------------

  r.get('/owner/cleanup', ownerOnly, async (c) => {
    const now = Date.now();
    const [counts, last, cands] = await Promise.all([
      rawRecordingCounts(c.env, now),
      c.env.DB
        .prepare('SELECT started_at, ok FROM cron_run WHERE name = ? ORDER BY started_at DESC LIMIT 1')
        .bind(CLEANUP_JOB)
        .first<{ started_at: number; ok: number | null }>(),
      c.env.DB
        .prepare('SELECT r2_key, reason, size, found_at FROM cleanup_candidate WHERE deleted_at IS NULL ORDER BY found_at, r2_key')
        .all<{ r2_key: string; reason: string; size: number | null; found_at: number }>(),
    ]);
    // A listed file that has since been used again is no longer a candidate: hide it.
    const still = new Set((await candidateRows(c.env, now, cands.results.map((k) => k.r2_key))).map((k) => k.key));
    return c.json({
      ...counts,
      lastRun: last ? { at: last.started_at, ok: last.ok === 1 } : null,
      candidates: cands.results.filter((k) => still.has(k.r2_key)).map((k) => ({ key: k.r2_key, reason: k.reason, size: k.size, foundAt: k.found_at })),
    });
  });

  r.post('/owner/cleanup/delete', ownerOnly, async (c) => {
    const body = CleanupDeleteBody.parse(await readJson(c));
    requireConfirm(body.confirm, 'DELETE');
    const now = Date.now();
    const { deleted, skipped } = await deleteCandidates(c.env, body.keys, now);
    await auditedBatch(
      c.env,
      c.get('staff'),
      { action: 'cleanup.delete', targetType: 'cleanup', targetId: null, reason: body.reason, details: { deleted: deleted.length, skipped } },
      deleted.flatMap((key) => [
        c.env.DB.prepare('UPDATE cleanup_candidate SET deleted_at = ? WHERE r2_key = ?').bind(now, key),
        c.env.DB.prepare('DELETE FROM upload WHERE key = ?').bind(key),
      ]),
      now,
    );
    return c.json({ deleted: deleted.length, skipped });
  });

  return r;
}

