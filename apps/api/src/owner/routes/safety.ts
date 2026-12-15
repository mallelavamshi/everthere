import { Hono } from 'hono';
import { ConfirmedReasonBody, FlagReviewBody, ReasonBody, type SafetyItem, type SafetyItemView } from '@everthere/shared';
import type { Env } from '../../env';
import { apiError, readJson } from '../../http';
import { napster as makeNapster } from '../../napster/client';
import { normalizeTranscript } from '../../lib/transcript';
import { endLiveCall, LIVE_SESSION_SQL, type SessionNapster } from '../../services/sessions';
import { auditedBatch, auditStmt, type Staff } from '../audit';
import { requireConfirm } from '../confirm';
import { requireRole, type OwnerAppEnv } from '../roles';

const LIMIT = 100;
const CONTEXT_TURNS = 3;
const FALLBACK_TURNS = 6;
const notFound = () => apiError('NOT_FOUND', 'Not found');

/** A parent report, or a serious concern the avatar or the after-call check raised. */
const REPORT_SQL = `sf.category = 'reported'`;
const CONCERN_SQL = `(sf.source IN ('live', 'post') AND sf.severity = 'high')`;

type Row = {
  id: string;
  session_id: string;
  created_at: number;
  category: string;
  severity: string;
  quote: string | null;
  review_status: string | null;
  family_id: string | null;
  avatar_id: string;
  child_name: string | null;
};

const COLUMNS = `sf.id, sf.session_id, sf.created_at, sf.category, sf.severity, sf.quote, fr.status AS review_status,
    c.family_id, s.avatar_id, c.name AS child_name`;
const FROM_SQL = `FROM session_flag sf JOIN comfort_session s ON s.id = sf.session_id
  LEFT JOIN child c ON c.id = s.child_id LEFT JOIN flag_review fr ON fr.flag_id = sf.id`;
const SELECT = `SELECT ${COLUMNS} ${FROM_SQL}`;

const itemOf = (r: Row): SafetyItem => ({
  flagId: r.id,
  sessionId: r.session_id,
  at: r.created_at,
  category: r.category,
  severity: r.severity,
  quote: r.quote,
  status: (r.review_status ?? 'open') as SafetyItem['status'],
  familyId: r.family_id,
  avatarId: r.avatar_id,
  childFirstName: r.child_name?.trim().split(/\s+/)[0] || null,
});

/** The turns around the quote (first match, ignoring case), or the end of the call when it can't be found. */
function contextOf(transcriptJson: string | null, quote: string | null): { speaker: string; text: string }[] {
  let turns: { role: string; text: string }[];
  try {
    turns = normalizeTranscript(transcriptJson ? JSON.parse(transcriptJson) : []);
  } catch {
    return [];
  }
  const needle = quote?.trim().toLowerCase();
  const at = needle ? turns.findIndex((t) => String(t.text ?? '').toLowerCase().includes(needle)) : -1;
  const slice = at < 0 ? turns.slice(-FALLBACK_TURNS) : turns.slice(Math.max(0, at - CONTEXT_TURNS), at + CONTEXT_TURNS + 1);
  return slice.map((t) => ({ speaker: String(t.role ?? ''), text: String(t.text ?? '') }));
}

/** Support staff may open only what the queue shows: a parent report or a serious concern. */
const isQueued = (f: { category: string; source: string; severity: string }): boolean =>
  f.category === 'reported' || (['live', 'post'].includes(f.source) && f.severity === 'high');

async function requireFlagAccess(env: Pick<Env, 'DB'>, staff: Staff, id: string) {
  const f = await env.DB
    .prepare('SELECT category, source, severity FROM session_flag WHERE id = ?')
    .bind(id)
    .first<{ category: string; source: string; severity: string }>();
  if (!f) throw notFound();
  if (staff.role !== 'owner' && !isQueued(f)) throw apiError('FORBIDDEN', 'Not allowed for your role');
}

/** The switch only applies to an avatar that exists and has not been retired. */
async function requireNotRetired(env: Pick<Env, 'DB'>, id: string): Promise<void> {
  const a = await env.DB.prepare('SELECT status FROM avatar WHERE id = ?').bind(id).first<{ status: string }>();
  if (!a) throw notFound();
  if (a.status === 'retired') throw apiError('INVALID', 'This avatar has been retired.');
}

/** Ends every live call, one audit row each plus one for the sweep. Shared by the calls page and the switches page. */
export async function endAllCalls(
  env: Env,
  staff: Staff,
  n: SessionNapster,
  body: { reason: string; confirm?: string },
): Promise<{ count: number }> {
  requireConfirm(body.confirm, 'END');
  const { results } = await env.DB.prepare(`SELECT id FROM comfort_session WHERE ${LIVE_SESSION_SQL} ORDER BY started_at`).all<{ id: string }>();
  let count = 0;
  for (const s of results) {
    const now = Date.now();
    const audit = auditStmt(env, staff, { action: 'call.end', targetType: 'session', targetId: s.id, reason: body.reason, details: {} }, now);
    try {
      if (await endLiveCall(env, n, s.id, now, [audit])) count++;
    } catch (e) {
      console.error('owner end-all: could not end a call', s.id, e);
    }
  }
  await auditedBatch(env, staff, { action: 'call.end_all', targetType: 'session', targetId: null, reason: body.reason, details: { count } }, []);
  return { count };
}

export function safetyRoutes(opts: { napster?: SessionNapster } = {}) {
  const r = new Hono<OwnerAppEnv>();
  const both = requireRole('owner', 'support');
  const ownerOnly = requireRole('owner');
  const napster = (env: Env): SessionNapster => opts.napster ?? makeNapster(env.NAPSTER_API_KEY);

  r.get('/owner/safety', both, async (c) => {
    const tab = c.req.query('tab') ?? 'reports';
    const status = c.req.query('status') ?? 'open';
    if (tab !== 'reports' && tab !== 'concerns') throw apiError('INVALID', 'Unknown tab');
    if (status !== 'open' && status !== 'all') throw apiError('INVALID', 'Unknown status');
    const { results } = await c.env.DB
      .prepare(
        `${SELECT} WHERE ${tab === 'reports' ? REPORT_SQL : CONCERN_SQL}
           ${status === 'open' ? `AND (fr.status IS NULL OR fr.status = 'escalated')` : ''}
         ORDER BY COALESCE(fr.status = 'escalated', 0) DESC, sf.created_at DESC, sf.id LIMIT ${LIMIT}`,
      )
      .all<Row>();
    return c.json({ items: results.map(itemOf) });
  });

  r.get('/owner/flags/:id', both, async (c) => {
    const id = c.req.param('id');
    await requireFlagAccess(c.env, c.get('staff'), id);
    const row = await c.env.DB
      .prepare(`SELECT ${COLUMNS}, s.transcript_json ${FROM_SQL} WHERE sf.id = ?`)
      .bind(id)
      .first<Row & { transcript_json: string | null }>();
    if (!row) throw notFound();
    await auditedBatch(c.env, c.get('staff'), { action: 'flag.view', targetType: 'flag', targetId: id, reason: 'Opened from the safety queue', details: {} }, []);
    const view: SafetyItemView = { ...itemOf(row), context: contextOf(row.transcript_json, row.quote) };
    return c.json(view);
  });

  r.post('/owner/flags/:id/review', both, async (c) => {
    const id = c.req.param('id');
    const body = FlagReviewBody.parse(await readJson(c));
    const staff = c.get('staff');
    await requireFlagAccess(c.env, staff, id);
    const now = Date.now();
    await auditedBatch(
      c.env,
      staff,
      { action: 'flag.review', targetType: 'flag', targetId: id, reason: body.reason, details: { status: body.status } },
      [
        c.env.DB
          .prepare(
            `INSERT INTO flag_review (flag_id, status, note, reviewed_by, reviewed_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(flag_id) DO UPDATE SET status = excluded.status, note = excluded.note,
               reviewed_by = excluded.reviewed_by, reviewed_at = excluded.reviewed_at`,
          )
          .bind(id, body.status, body.note || null, staff.email, now),
      ],
      now,
    );
    return c.json({ ok: true });
  });

  r.post('/owner/sessions/:id/transcript', ownerOnly, async (c) => {
    const id = c.req.param('id');
    const body = ReasonBody.parse(await readJson(c));
    const s = await c.env.DB.prepare('SELECT transcript_json FROM comfort_session WHERE id = ?').bind(id).first<{ transcript_json: string | null }>();
    if (!s) throw notFound();
    await auditedBatch(c.env, c.get('staff'), { action: 'transcript.read', targetType: 'session', targetId: id, reason: body.reason, details: {} }, []);
    let transcript: ReturnType<typeof normalizeTranscript> = [];
    try {
      transcript = normalizeTranscript(s.transcript_json ? JSON.parse(s.transcript_json) : []);
    } catch {
      // An unreadable transcript shows as empty.
    }
    c.header('Cache-Control', 'no-store');
    return c.json({ transcript });
  });

  r.post('/owner/avatars/:id/disable', ownerOnly, async (c) => {
    const id = c.req.param('id');
    const body = ConfirmedReasonBody.parse(await readJson(c));
    await requireNotRetired(c.env, id);
    requireConfirm(body.confirm, 'OFF');
    const now = Date.now();
    await auditedBatch(
      c.env,
      c.get('staff'),
      { action: 'avatar.disable', targetType: 'avatar', targetId: id, reason: body.reason, details: {} },
      [c.env.DB.prepare('UPDATE avatar SET disabled_at = ?, disabled_reason = ? WHERE id = ?').bind(now, body.reason, id)],
      now,
    );
    return c.json({ ok: true });
  });

  r.post('/owner/avatars/:id/enable', ownerOnly, async (c) => {
    const id = c.req.param('id');
    const body = ReasonBody.parse(await readJson(c));
    await requireNotRetired(c.env, id);
    await auditedBatch(c.env, c.get('staff'), { action: 'avatar.enable', targetType: 'avatar', targetId: id, reason: body.reason, details: {} }, [
      c.env.DB.prepare('UPDATE avatar SET disabled_at = NULL, disabled_reason = NULL WHERE id = ?').bind(id),
    ]);
    return c.json({ ok: true });
  });

  // Registered before the `:id` route so "end-all" is never read as a call id.
  r.post('/owner/calls/end-all', ownerOnly, async (c) => {
    const body = ConfirmedReasonBody.parse(await readJson(c));
    return c.json(await endAllCalls(c.env, c.get('staff'), napster(c.env), body));
  });

  r.post('/owner/calls/:id/end', ownerOnly, async (c) => {
    const id = c.req.param('id');
    const body = ConfirmedReasonBody.parse(await readJson(c));
    if (!(await c.env.DB.prepare('SELECT 1 FROM comfort_session WHERE id = ?').bind(id).first())) throw notFound();
    requireConfirm(body.confirm, 'END');
    const staff = c.get('staff');
    const now = Date.now();
    // The change and its audit row are one batch; a call that was not live is audited on its own.
    const audit = auditStmt(c.env, staff, { action: 'call.end', targetType: 'session', targetId: id, reason: body.reason, details: {} }, now);
    const ended = await endLiveCall(c.env, napster(c.env), id, now, [audit]);
    if (!ended) {
      await auditedBatch(c.env, staff, { action: 'call.end', targetType: 'session', targetId: id, reason: body.reason, details: { ended: false } }, [], now);
    }
    return c.json({ ended });
  });

  return r;
}
