import { Hono } from 'hono';
import { ConfirmedReasonBody, LIMITS, ReasonBody, type AvatarQueueItem, type CallHistoryItem, type CallHistoryView, type LiveCallView } from '@everthere/shared';
import type { Env } from '../../env';
import { apiError, readJson } from '../../http';
import { napster as makeNapster } from '../../napster/client';
import { canRetryAvatar, loadAvatar, retireAvatarNow, retryAvatar, type AvatarNapster } from '../../services/avatars';
import { LIVE_SESSION_SQL } from '../../services/sessions';
import { auditStmt, auditStmtIf } from '../audit';
import { requireConfirm } from '../confirm';
import { requireRole, type OwnerAppEnv } from '../roles';

const DAY_MS = 86_400_000;
const FAILED_KEEP_MS = 7 * DAY_MS;
const PAGE = 50;
const notFound = () => apiError('NOT_FOUND', 'Not found');

/** The family an avatar belongs to: its parent's family. */
const AVATAR_FAMILY_SQL = `(SELECT fm.family_id FROM family_member fm WHERE fm.user_id = a.user_id ORDER BY fm.family_id LIMIT 1)`;

export function avatarQueueRoutes(opts: { napster?: AvatarNapster } = {}) {
  const r = new Hono<OwnerAppEnv>();
  const ownerOnly = requireRole('owner');
  const both = requireRole('owner', 'support');
  const napster = (env: Env): AvatarNapster => opts.napster ?? makeNapster(env.NAPSTER_API_KEY);

  r.get('/owner/avatars/queue', both, async (c) => {
    const now = Date.now();
    const { results } = await c.env.DB
      .prepare(
        `SELECT a.*, ${AVATAR_FAMILY_SQL} AS family_id FROM avatar a
         WHERE a.status = 'creating' OR (a.status = 'failed' AND a.created_at > ?)
         ORDER BY a.created_at, a.id`,
      )
      .bind(now - FAILED_KEEP_MS)
      .all<Parameters<typeof canRetryAvatar>[0] & { family_id: string | null }>();
    const items = results.map((a): AvatarQueueItem => ({
      id: a.id,
      familyId: a.family_id,
      kind: a.kind,
      status: a.status,
      ageMs: now - a.created_at,
      napsterCompanionId: a.napster_companion_id,
      napsterAgentId: a.napster_agent_id,
      canRetry: canRetryAvatar(a),
    }));
    return c.json({ items });
  });

  r.post('/owner/avatars/:id/retry', ownerOnly, async (c) => {
    const id = c.req.param('id');
    const body = ReasonBody.parse(await readJson(c));
    const failed = await loadAvatar(c.env, id);
    if (!failed) throw notFound();
    if (failed.status !== 'failed') throw apiError('INVALID', 'Only an avatar that failed can be tried again');
    if (await c.env.DB.prepare(`SELECT 1 FROM avatar WHERE retry_of = ? AND status != 'failed'`).bind(id).first()) {
      throw apiError('INVALID', 'A new build is already running for this avatar');
    }
    const staff = c.get('staff');
    const now = Date.now();
    // The new row and the audit row (which names it) are one batch.
    const created = await retryAvatar(c.env, napster(c.env), failed, now, (newId) => [
      auditStmt(c.env, staff, { action: 'avatar.retry', targetType: 'avatar', targetId: id, reason: body.reason, details: { newAvatarId: newId } }, now),
    ]);
    return c.json({ newAvatarId: created.id });
  });

  r.post('/owner/avatars/:id/retire', ownerOnly, async (c) => {
    const id = c.req.param('id');
    const body = ConfirmedReasonBody.parse(await readJson(c));
    const avatar = await loadAvatar(c.env, id);
    if (!avatar) throw notFound();
    requireConfirm(body.confirm, 'RETIRE');
    if (avatar.status === 'retired') throw apiError('INVALID', 'This avatar is already retired');
    const now = Date.now();
    await retireAvatarNow(c.env, napster(c.env), avatar, now, [
      auditStmtIf(c.env, c.get('staff'), { action: 'avatar.retire', targetType: 'avatar', targetId: id, reason: body.reason, details: {} }, now, `EXISTS (SELECT 1 FROM avatar WHERE id = ? AND status != 'retired')`, [id]),
    ]);
    return c.json({ ok: true });
  });

  return r;
}

const encodeCursor = (startedAt: number, id: string): string => btoa(`${startedAt}|${id}`);
function decodeCursor(raw: string): { startedAt: number; id: string } {
  try {
    const [t, ...rest] = atob(raw).split('|');
    const startedAt = Number(t);
    const id = rest.join('|');
    if (Number.isFinite(startedAt) && id) return { startedAt, id };
  } catch {
    // falls through
  }
  throw apiError('INVALID', 'Unknown page');
}
const epoch = (v: string | undefined, name: string): number | null => {
  if (v === undefined || v === '') return null;
  if (!/^\d+$/.test(v)) throw apiError('INVALID', `${name} must be a time in milliseconds`);
  return Number(v);
};

/** The family a call belongs to: the child's, or (a test call) the avatar owner's. */
const CALL_FAMILY_SQL = `COALESCE(c.family_id, ${AVATAR_FAMILY_SQL})`;

export function callRoutes() {
  const r = new Hono<OwnerAppEnv>();
  const both = requireRole('owner', 'support');

  r.get('/owner/calls/live', both, async (c) => {
    const { results } = await c.env.DB
      .prepare(
        `SELECT s.id, s.started_at, s.avatar_id, COALESCE(s.max_call_ms, ${LIMITS.sessionMaxMs}) AS cap_ms,
           u.name AS caregiver_name, ch.name AS child_name, o.name AS org_name
         FROM (SELECT * FROM comfort_session WHERE ${LIVE_SESSION_SQL}) s
         LEFT JOIN user u ON u.id = s.caregiver_user_id
         LEFT JOIN child ch ON ch.id = s.child_id
         LEFT JOIN org o ON o.id = s.org_id
         ORDER BY s.started_at, s.id`,
      )
      .all<{ id: string; started_at: number; avatar_id: string; cap_ms: number; caregiver_name: string | null; child_name: string | null; org_name: string | null }>();
    const items = results.map((s): LiveCallView => ({
      id: s.id,
      startedAt: s.started_at,
      caregiverName: s.caregiver_name ?? '',
      childFirstName: s.child_name?.trim().split(/\s+/)[0] || null,
      avatarId: s.avatar_id,
      orgName: s.org_name,
      capMs: s.cap_ms,
    }));
    return c.json({ items });
  });

  r.get('/owner/calls', both, async (c) => {
    const q = c.req.query();
    const from = epoch(q.from, 'from');
    const to = epoch(q.to, 'to');
    const cursor = q.cursor ? decodeCursor(q.cursor) : null;
    const where: string[] = [];
    const binds: unknown[] = [];
    const add = (sql: string, ...b: unknown[]) => {
      where.push(sql);
      binds.push(...b);
    };
    if (from !== null) add('s.started_at >= ?', from);
    if (to !== null) add('s.started_at <= ?', to);
    if (q.familyId) add(`${CALL_FAMILY_SQL} = ?`, q.familyId);
    if (q.orgId) add('s.org_id = ?', q.orgId);
    if (q.avatarId) add('s.avatar_id = ?', q.avatarId);
    const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const FROM = `FROM comfort_session s
      LEFT JOIN child c ON c.id = s.child_id
      LEFT JOIN avatar a ON a.id = s.avatar_id
      LEFT JOIN family f ON f.id = ${CALL_FAMILY_SQL}`;

    const page = cursor ? `${filter ? `${filter} AND` : 'WHERE'} (s.started_at, s.id) < (?, ?)` : filter;
    const [rows, totals] = await Promise.all([
      c.env.DB
        .prepare(
          `SELECT s.id, s.started_at, s.duration_s, s.cost_usd, s.kind, s.ended_reason, s.summary IS NOT NULL AND s.summary != '' AS has_summary,
             (SELECT COUNT(*) FROM session_flag sf WHERE sf.session_id = s.id) AS flag_count,
             ${CALL_FAMILY_SQL} AS family_id, s.org_id, s.avatar_id, f.kind AS family_kind
           ${FROM} ${page} ORDER BY s.started_at DESC, s.id DESC LIMIT ${PAGE + 1}`,
        )
        .bind(...binds, ...(cursor ? [cursor.startedAt, cursor.id] : []))
        .all<{
          id: string; started_at: number; duration_s: number | null; cost_usd: number | null; kind: 'child' | 'test'; ended_reason: string | null;
          has_summary: number; flag_count: number; family_id: string | null; org_id: string | null; avatar_id: string; family_kind: string | null;
        }>(),
      c.env.DB
        .prepare(`SELECT COUNT(*) AS calls, COALESCE(SUM(s.duration_s), 0) AS seconds, COALESCE(SUM(s.cost_usd), 0) AS cost ${FROM} ${filter}`)
        .bind(...binds)
        .first<{ calls: number; seconds: number; cost: number }>(),
    ]);
    const more = rows.results.length > PAGE;
    const shown = rows.results.slice(0, PAGE);
    const last = shown.at(-1);
    const items = shown.map((s): CallHistoryItem => ({
      id: s.id,
      startedAt: s.started_at,
      durationS: s.duration_s,
      costUsd: s.cost_usd,
      kind: s.family_kind === 'daycare_demo' ? 'demo' : s.kind,
      endedReason: s.ended_reason,
      hasSummary: s.has_summary === 1,
      flagCount: s.flag_count,
      familyId: s.family_id,
      orgId: s.org_id,
      avatarId: s.avatar_id,
    }));
    const view: CallHistoryView = {
      items,
      nextCursor: more && last ? encodeCursor(last.started_at, last.id) : null,
      totals: { calls: totals?.calls ?? 0, minutes: Math.round(((totals?.seconds ?? 0) / 60) * 10) / 10, costUsd: Math.round((totals?.cost ?? 0) * 1e4) / 1e4 },
    };
    return c.json(view);
  });

  return r;
}
