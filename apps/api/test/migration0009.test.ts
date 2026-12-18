import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers';
import migration0009 from '../migrations/0009_owner_console.sql?raw';

const APPROVE_SQL = /UPDATE `?org`? SET[^;]*;/i.exec(migration0009)?.[0] ?? '';

describe('migration 0009 owner console', () => {
  it('existing org rows are approved', async () => {
    const { env } = makeApp();
    await env.DB.prepare(`INSERT INTO org (id, name) VALUES ('o-m9', 'Old Daycare')`).run();
    await env.DB.prepare(`UPDATE org SET status = 'pending', approved_at = NULL WHERE id = 'o-m9'`).run();
    expect(APPROVE_SQL).toContain("`status` = 'approved'");
    await env.DB.prepare(APPROVE_SQL).run();
    const row = await env.DB.prepare(`SELECT status, approved_at FROM org WHERE id = 'o-m9'`).first<{
      status: string;
      approved_at: number;
    }>();
    expect(row!.status).toBe('approved');
    expect(row!.approved_at).toBeGreaterThan(1_700_000_000_000);
  });

  it('audit_log refuses update and delete', async () => {
    const { env } = makeApp();
    await env.DB.prepare(
      `INSERT INTO audit_log (id, at, actor_email, actor_role, action, target_type, target_id, reason)
       VALUES ('al1', 1, 'o@x.com', 'owner', 'test', 'family', 'f1', 'because')`,
    ).run();
    await expect(env.DB.prepare(`UPDATE audit_log SET reason = 'x' WHERE id = 'al1'`).run()).rejects.toThrow(/append-only/);
    await expect(env.DB.prepare(`DELETE FROM audit_log WHERE id = 'al1'`).run()).rejects.toThrow(/append-only/);
  });

  it('new family defaults to standard kind and new org to pending', async () => {
    const { env } = makeApp();
    await env.DB.prepare(`INSERT INTO family (id, created_at) VALUES ('f-m9', 1)`).run();
    await env.DB.prepare(`INSERT INTO org (id, name) VALUES ('o-m9b', 'New Daycare')`).run();
    const f = await env.DB.prepare(`SELECT kind FROM family WHERE id = 'f-m9'`).first<{ kind: string }>();
    const o = await env.DB.prepare(
      `SELECT status, created_by_owner, demo_enabled, demo_topup_seconds FROM org WHERE id = 'o-m9b'`,
    ).first<Record<string, unknown>>();
    expect(f!.kind).toBe('standard');
    expect(o).toEqual({ status: 'pending', created_by_owner: 0, demo_enabled: 1, demo_topup_seconds: 0 });
  });
});
