import { Hono } from 'hono';
import { guardStatus } from '../../services/creditGuard';
import { PUSH_FAILED, PUSH_SENT, sourceColours } from '../../services/ops';
import { requireRole, type OwnerAppEnv } from '../roles';

export const healthRoutes = new Hono<OwnerAppEnv>();

healthRoutes.use('/owner/health', requireRole('owner', 'support'));

const RECENT_LIMIT = 50;
const PUSH_DAYS = 7;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

healthRoutes.get('/owner/health', async (c) => {
  const now = Date.now();
  const db = c.env.DB;
  const [sources, recent, cron, pushRows, creditGuard] = await Promise.all([
    sourceColours(c.env, now),
    db
      .prepare('SELECT id, at, source, kind, status_code, route, detail FROM ops_event WHERE kind NOT IN (?, ?) ORDER BY at DESC LIMIT ?')
      .bind(PUSH_SENT, PUSH_FAILED, RECENT_LIMIT)
      .all<{ id: string; at: number; source: string; kind: string; status_code: number | null; route: string | null; detail: string | null }>(),
    db
      .prepare(
        `SELECT r.name, r.started_at, r.ok FROM cron_run r
         WHERE r.started_at = (SELECT MAX(started_at) FROM cron_run WHERE name = r.name)
         GROUP BY r.name ORDER BY r.name`,
      )
      .all<{ name: string; started_at: number; ok: number | null }>(),
    db
      .prepare('SELECT id, kind, status_code FROM ops_event WHERE kind IN (?, ?) AND at >= ?')
      .bind(PUSH_SENT, PUSH_FAILED, now - PUSH_DAYS * DAY_MS)
      .all<{ id: string; kind: string; status_code: number | null }>(),
    guardStatus(c.env, now),
  ]);

  const days = new Map<string, { day: string; sent: number; failed: number }>();
  for (const r of pushRows.results) {
    const hour = Number(r.id.split(':')[1]);
    if (!Number.isFinite(hour)) continue;
    const day = new Date(Math.floor(hour / HOUR_MS) * HOUR_MS).toISOString().slice(0, 10);
    const d = days.get(day) ?? { day, sent: 0, failed: 0 };
    if (r.kind === PUSH_SENT) d.sent += r.status_code ?? 0;
    else d.failed += r.status_code ?? 0;
    days.set(day, d);
  }

  return c.json({
    sources,
    recent: recent.results.map((r) => ({ id: r.id, at: r.at, source: r.source, kind: r.kind, statusCode: r.status_code, route: r.route, detail: r.detail })),
    cron: cron.results.map((r) => ({ name: r.name, lastRunAt: r.started_at, ok: r.ok === 1 })),
    push: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
    creditGuard,
  });
});
