import { Hono } from 'hono';
import { apiError } from '../../http';
import { requireRole, type OwnerAppEnv } from '../roles';

const PAGE = 50;
const CSV_MAX = 10_000;
const COLUMNS = ['at', 'actor_email', 'actor_role', 'action', 'target_type', 'target_id', 'reason', 'details_json'] as const;

type Row = { id: string; at: number } & Record<(typeof COLUMNS)[number], string | number | null>;

const EXACT: [query: string, column: string][] = [
  ['actor', 'actor_email'],
  ['action', 'action'],
  ['targetType', 'target_type'],
  ['targetId', 'target_id'],
];

function timeParam(v: string | undefined): number | null {
  if (v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw apiError('INVALID', 'Dates must be a time in milliseconds');
  return n;
}

function decodeCursor(v: string): { at: number; id: string } {
  try {
    const [at, ...rest] = atob(v).split('|');
    const id = rest.join('|');
    if (Number.isFinite(Number(at)) && id) return { at: Number(at), id };
  } catch {
    // falls through to the error below
  }
  throw apiError('INVALID', 'That page marker is not valid');
}

/** RFC 4180 quoting, plus a leading quote on anything a spreadsheet would run as a formula. */
function csvField(v: string | number | null): string {
  let s = v === null ? '' : String(v);
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const auditRoutes = new Hono<OwnerAppEnv>();

auditRoutes.get('/owner/audit', requireRole('owner', 'support'), async (c) => {
  const format = c.req.query('format') ?? 'json';
  if (format !== 'json' && format !== 'csv') throw apiError('INVALID', 'Unknown format');
  const where: string[] = [];
  const binds: unknown[] = [];
  for (const [param, column] of EXACT) {
    const v = c.req.query(param);
    if (v) {
      where.push(`${column} = ?`);
      binds.push(v);
    }
  }
  const from = timeParam(c.req.query('from'));
  const to = timeParam(c.req.query('to'));
  if (from !== null) {
    where.push('at >= ?');
    binds.push(from);
  }
  if (to !== null) {
    where.push('at <= ?');
    binds.push(to);
  }
  const csv = format === 'csv';
  const cursor = !csv && c.req.query('cursor') ? decodeCursor(c.req.query('cursor')!) : null;
  if (cursor) {
    where.push('(at < ? OR (at = ? AND id < ?))');
    binds.push(cursor.at, cursor.at, cursor.id);
  }
  const limit = csv ? CSV_MAX : PAGE + 1;
  const { results } = await c.env.DB
    .prepare(
      `SELECT id, ${COLUMNS.join(', ')} FROM audit_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY at DESC, id DESC LIMIT ${limit}`,
    )
    .bind(...binds)
    .all<Row>();

  if (csv) {
    const lines = [COLUMNS.join(','), ...results.map((r) => COLUMNS.map((k) => csvField(r[k])).join(','))];
    return new Response(lines.join('\r\n') + '\r\n', {
      headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="audit.csv"', 'cache-control': 'no-store' },
    });
  }
  const page = results.slice(0, PAGE);
  const last = page[page.length - 1];
  const nextCursor = results.length > PAGE && last ? btoa(`${last.at}|${last.id}`) : null;
  return c.json({
    items: page.map((r) => ({
      id: r.id,
      at: r.at,
      actorEmail: r.actor_email,
      actorRole: r.actor_role,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id,
      reason: r.reason,
      details: r.details_json ? JSON.parse(r.details_json as string) : null,
    })),
    nextCursor,
  });
});
