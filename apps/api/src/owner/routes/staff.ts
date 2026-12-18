import { Hono } from 'hono';
import { AddStaffBody, ChangeStaffRoleBody, RemoveStaffBody } from '@everthere/shared';
import { apiError, readJson } from '../../http';
import { auditedBatch } from '../audit';
import { parseList, staffTargetId } from '../staff';
import { requireRole, type OwnerAppEnv } from '../roles';

type StaffRow = { email: string; role: 'owner' | 'support'; added_by: string; added_at: number };

export const staffRoutes = new Hono<OwnerAppEnv>();

staffRoutes.use('/owner/staff', requireRole('owner'));
staffRoutes.use('/owner/staff/*', requireRole('owner'));

staffRoutes.get('/owner/staff', async (c) => {
  const { results } = await c.env.DB
    .prepare('SELECT email, role, added_by, added_at FROM owner_staff WHERE removed_at IS NULL ORDER BY added_at')
    .all<StaffRow>();
  return c.json({ staff: results.map((r) => ({ email: r.email, role: r.role, addedBy: r.added_by, addedAt: r.added_at })) });
});

staffRoutes.post('/owner/staff', async (c) => {
  const body = AddStaffBody.parse(await readJson(c));
  const now = Date.now();
  await auditedBatch(
    c.env,
    c.get('staff'),
    { action: 'staff.add', targetType: 'staff', targetId: await staffTargetId(body.email), reason: body.reason, details: { role: body.role } },
    [
      c.env.DB
        .prepare(
          'INSERT INTO owner_staff (email, role, added_by, added_at, removed_at) VALUES (?, ?, ?, ?, NULL) ON CONFLICT(email) DO UPDATE SET role = excluded.role, added_by = excluded.added_by, added_at = excluded.added_at, removed_at = NULL',
        )
        .bind(body.email, body.role, c.get('staff').email, now),
    ],
    now,
  );
  return c.json({ email: body.email, role: body.role });
});

async function activeRow(c: { env: { DB: D1Database } }, email: string): Promise<StaffRow> {
  const row = await c.env.DB
    .prepare('SELECT email, role, added_by, added_at FROM owner_staff WHERE email = ? AND removed_at IS NULL')
    .bind(email)
    .first<StaffRow>();
  if (!row) throw apiError('NOT_FOUND', 'No such staff member');
  return row;
}

/**
 * Refuses leaving no owner besides `email`: someone must be able to manage staff. An OWNER_EMAILS address is always an
 * owner, so it counts as well as an owner row in the staff list.
 */
async function requireAnotherOwner(c: { env: { DB: D1Database; OWNER_EMAILS?: string } }, email: string): Promise<void> {
  if (parseList(c.env.OWNER_EMAILS).some((e) => e !== email)) return;
  const other = await c.env.DB
    .prepare("SELECT 1 AS x FROM owner_staff WHERE role = 'owner' AND removed_at IS NULL AND email <> ? LIMIT 1")
    .bind(email)
    .first();
  if (!other) throw apiError('INVALID', 'There must be at least one owner.');
}

staffRoutes.patch('/owner/staff/:email', async (c) => {
  const email = c.req.param('email').trim().toLowerCase();
  const body = ChangeStaffRoleBody.parse(await readJson(c));
  if (email === c.get('staff').email) throw apiError('INVALID', "You can't change your own role. Ask another owner.");
  const current = await activeRow(c, email);
  if (current.role === 'owner' && body.role !== 'owner') await requireAnotherOwner(c, email);
  await auditedBatch(
    c.env,
    c.get('staff'),
    { action: 'staff.role', targetType: 'staff', targetId: await staffTargetId(email), reason: body.reason, details: { role: body.role } },
    [c.env.DB.prepare('UPDATE owner_staff SET role = ? WHERE email = ? AND removed_at IS NULL').bind(body.role, email)],
  );
  return c.json({ email, role: body.role });
});

staffRoutes.delete('/owner/staff/:email', async (c) => {
  const email = c.req.param('email').trim().toLowerCase();
  const body = RemoveStaffBody.parse(await readJson(c));
  if (email === c.get('staff').email) throw apiError('INVALID', 'You cannot remove yourself');
  const row = await activeRow(c, email);
  if (row.role === 'owner') await requireAnotherOwner(c, email);
  const now = Date.now();
  await auditedBatch(
    c.env,
    c.get('staff'),
    { action: 'staff.remove', targetType: 'staff', targetId: await staffTargetId(email), reason: body.reason, details: { role: row.role } },
    [c.env.DB.prepare('UPDATE owner_staff SET removed_at = ? WHERE email = ? AND removed_at IS NULL').bind(now, email)],
    now,
  );
  return c.json({ ok: true });
});
