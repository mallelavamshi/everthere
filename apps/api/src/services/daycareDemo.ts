// Each approved daycare gets a demo family: an internal demo parent (no sign-in account), a "Demo child" connected to
// the daycare's first classroom, and a copy of one shared library avatar. Demo calls have their own monthly minutes
// (they cost real Napster money, so they count toward the spending cap, but never toward commission, family minutes
// or business numbers).
import type { Env } from '../env';
import { apiError } from '../http';
import { windowEnd, windowStart } from './windows';
import { recordOps } from './ops';
import { getSetting } from './platform';

type E = Pick<Env, 'DB'>;

/** A demo call is never capped shorter than this, however few demo seconds are left. */
export const MIN_DEMO_CALL_MS = 60_000;

export type DaycareDemo = { familyId: string; childId: string; avatarId: string | null };

/** Fixed ids per daycare: creating the demo twice (or at the same time twice) can only ever make one set. */
export const demoIds = (orgId: string) => ({
  userId: `demo-parent-${orgId}`,
  familyId: `demo-family-${orgId}`,
  childId: `demo-child-${orgId}`,
  avatarId: `demo-avatar-${orgId}`,
  connectionId: `demo-connection-${orgId}`,
  enrollmentId: `demo-enrollment-${orgId}`,
});

/** The demo avatar used by the fewest daycares (avatar rows on its Napster agent); a tie goes to the oldest. */
async function pickLibraryAvatar(env: E): Promise<{ napster_agent_id: string; napster_companion_id: string | null; photo_key: string | null; parent_title: string } | null> {
  return env.DB
    .prepare(
      `SELECT d.napster_agent_id, d.napster_companion_id, d.photo_key, d.parent_title FROM demo_avatar d
       WHERE d.removed_at IS NULL AND d.napster_agent_id IS NOT NULL
       ORDER BY (SELECT COUNT(*) FROM avatar a WHERE a.napster_agent_id = d.napster_agent_id), d.added_at, d.id LIMIT 1`,
    )
    .first();
}

/**
 * Creates the daycare's demo family, child, connection, classroom seat, roster enrollment and library avatar in one batch. Skipped (null)
 * on the hackathon stack (DEMO_ENABLED is not '0') and when the daycare's demo is switched off. Safe to repeat: every
 * row has a fixed id, so a second call only fills in what is missing (an avatar, once the library has one).
 * An empty library gives a demo without an avatar (avatarId null); the console flags it.
 */
export async function createDaycareDemo(env: Pick<Env, 'DB' | 'DEMO_ENABLED'>, orgId: string, now: number): Promise<DaycareDemo | null> {
  if (env.DEMO_ENABLED !== '0') return null;
  const org = await env.DB.prepare('SELECT id, timezone, demo_enabled FROM org WHERE id = ?').bind(orgId).first<{ id: string; timezone: string | null; demo_enabled: number }>();
  if (!org) throw apiError('NOT_FOUND', 'Not found');
  if (org.demo_enabled !== 1) return null;

  const ids = demoIds(orgId);
  const room = await env.DB.prepare('SELECT id FROM classroom WHERE org_id = ? ORDER BY rowid LIMIT 1').bind(orgId).first<{ id: string }>();
  const lib = await pickLibraryAvatar(env);
  const P = (sql: string, ...b: unknown[]) => env.DB.prepare(sql).bind(...b);

  const stmts = [
    P('INSERT OR IGNORE INTO user (id, name, email, created_at, is_demo) VALUES (?, ?, ?, ?, 0)', ids.userId, 'Demo parent', `demo-parent+${orgId}@everthere.invalid`, now),
    P(`INSERT OR IGNORE INTO family (id, created_at, kind, org_id) VALUES (?, ?, 'daycare_demo', ?)`, ids.familyId, now, orgId),
    P(`INSERT OR IGNORE INTO family_member (family_id, user_id, role) VALUES (?, ?, 'parent')`, ids.familyId, ids.userId),
    P('INSERT OR IGNORE INTO child (id, family_id, name, timezone) VALUES (?, ?, ?, ?)', ids.childId, ids.familyId, 'Demo child', org.timezone || 'America/New_York'),
    P(
      `INSERT INTO connection (id, child_id, kind, org_id, caregiver_user_id, transcript_access)
       SELECT ?, ?, 'daycare', ?, NULL, 0 WHERE NOT EXISTS (SELECT 1 FROM connection WHERE id = ?)`,
      ids.connectionId, ids.childId, orgId, ids.connectionId,
    ),
  ];
  if (room) {
    stmts.push(
      P('INSERT OR IGNORE INTO classroom_child (classroom_id, child_id) VALUES (?, ?)', room.id, ids.childId),
      // The roster lists enrollments: the demo child's is linked from the start (and never a second one).
      P(
        `INSERT INTO enrollment (id, org_id, classroom_id, child_name, invite_code, child_id, status, created_at)
         SELECT ?, ?, ?, 'Demo child', ?, ?, 'linked', ?
         WHERE NOT EXISTS (SELECT 1 FROM enrollment WHERE id = ? OR (child_id = ? AND org_id = ?))`,
        ids.enrollmentId, orgId, room.id, `demo:${orgId}`, ids.childId, now, ids.enrollmentId, ids.childId, orgId,
      ),
    );
  }
  if (lib) {
    stmts.push(
      // is_synthetic keeps the replaced-avatar cleanup and the owner's avatar queue away from the copy.
      P(
        `INSERT OR IGNORE INTO avatar (id, user_id, napster_agent_id, napster_companion_id, photo_key, status, approved_at, parent_title, created_at, is_synthetic)
         VALUES (?, ?, ?, ?, ?, 'approved', ?, ?, ?, 1)`,
        ids.avatarId, ids.userId, lib.napster_agent_id, lib.napster_companion_id, lib.photo_key, now, lib.parent_title, now,
      ),
      P('INSERT OR IGNORE INTO comfort_plan (child_id, avatar_id, parent_title) VALUES (?, ?, ?)', ids.childId, ids.avatarId, lib.parent_title),
    );
  }
  await env.DB.batch(stmts);

  const avatar = await env.DB.prepare('SELECT id FROM avatar WHERE id = ?').bind(ids.avatarId).first();
  return { familyId: ids.familyId, childId: ids.childId, avatarId: avatar ? ids.avatarId : null };
}

/**
 * Makes sure an approved daycare's demo is complete (family, child, classroom seat, library avatar), and never throws:
 * a failure is recorded as a demo_setup_failed ops event. Called whenever something that could complete a demo
 * happens (first classroom, a new library avatar, the demo switched on) and by the owner's manual retry.
 */
export async function ensureDaycareDemo(env: Pick<Env, 'DB' | 'DEMO_ENABLED'>, orgId: string, now: number): Promise<void> {
  try {
    const org = await env.DB.prepare('SELECT status FROM org WHERE id = ?').bind(orgId).first<{ status: string }>();
    if (org?.status === 'approved') await createDaycareDemo(env, orgId, now);
  } catch (e) {
    await recordOps(env, { source: 'api', kind: 'demo_setup_failed', detail: e instanceof Error ? e.name : 'error' });
  }
}

/** After a library avatar is added: gives every approved daycare whose demo has no avatar one (at most 50 a call). */
export async function fillMissingDemoAvatars(env: Pick<Env, 'DB' | 'DEMO_ENABLED'>, now: number): Promise<void> {
  const { results } = await env.DB
    .prepare(
      `SELECT f.org_id FROM family f JOIN org o ON o.id = f.org_id
       WHERE f.kind = 'daycare_demo' AND o.status = 'approved' AND o.demo_enabled = 1
         AND NOT EXISTS (SELECT 1 FROM avatar a WHERE a.user_id = 'demo-parent-' || f.org_id)
       ORDER BY f.rowid LIMIT 50`,
    )
    .all<{ org_id: string }>();
  for (const r of results) await ensureDaycareDemo(env, r.org_id, now);
}

// ---- demo minutes ------------------------------------------------------------------------------------------------

/** The demo's monthly window holding `now`, in monthly steps from the approval (the same rule as plan windows). */
export function demoWindow(approvedAt: number, now: number): { start: number; end: number } {
  return { start: windowStart(approvedAt, now), end: windowEnd(approvedAt, now) };
}

export type DemoOrg = {
  id: string;
  approved_at: number | null;
  demo_enabled: number;
  demo_minutes_monthly: number | null;
  demo_topup_seconds: number;
  demo_topup_window_start: number | null;
};

export type DemoAllowance = { enabled: boolean; included: number; used: number; start: number; end: number };

/**
 * A daycare's demo minutes now: the monthly allowance (the daycare's own override, else the platform setting) plus a
 * top-up made in this very window, and the seconds its demo child's calls have used in the window. Unused minutes
 * never roll over. Calls that failed to start don't count; a call still running counts once it has ended.
 */
export async function demoAllowance(env: E, org: DemoOrg, now: number, familyId: string = demoIds(org.id).familyId): Promise<DemoAllowance> {
  const anchor = org.approved_at ?? now;
  const w = demoWindow(anchor, now);
  const monthly = org.demo_minutes_monthly ?? (await getSetting(env, 'daycare_demo_minutes_monthly'));
  const topup = org.demo_topup_window_start === w.start ? org.demo_topup_seconds : 0;
  const row = await env.DB
    .prepare(
      `SELECT COALESCE(SUM(s.duration_s), 0) AS used FROM comfort_session s JOIN child c ON c.id = s.child_id
       WHERE c.family_id = ? AND s.kind = 'child' AND s.status != 'failed' AND s.started_at >= ? AND s.started_at < ?`,
    )
    .bind(familyId, w.start, w.end)
    .first<{ used: number }>();
  const enabled = org.demo_enabled === 1;
  return { enabled, included: enabled ? monthly * 60 + topup : 0, used: row?.used ?? 0, start: w.start, end: w.end };
}

/** The allowance of a demo family (kind 'daycare_demo'), or null for any other family. */
export async function demoAllowanceOfFamily(env: E, familyId: string, now: number): Promise<DemoAllowance | null> {
  const org = await env.DB
    .prepare(
      `SELECT o.id, COALESCE(o.approved_at, f.created_at) AS approved_at, o.demo_enabled, o.demo_minutes_monthly, o.demo_topup_seconds, o.demo_topup_window_start
       FROM family f JOIN org o ON o.id = f.org_id WHERE f.id = ? AND f.kind = 'daycare_demo'`,
    )
    .bind(familyId)
    .first<DemoOrg>();
  return org ? demoAllowance(env, org, now, familyId) : null;
}

/** Throws DEMO_MINUTES_USED when the demo is switched off or this month's demo minutes are used up. */
export function assertDemoMinutes(a: DemoAllowance): void {
  if (!a.enabled) throw apiError('DEMO_MINUTES_USED', 'The demo is switched off.');
  if (a.used >= a.included) throw apiError('DEMO_MINUTES_USED', 'Demo minutes are used up for this month.');
}
