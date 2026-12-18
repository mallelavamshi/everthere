import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { getSetting, getSettings, setSettingStmt, SETTING_DEFAULTS } from '../src/services/platform';
import { auditedBatch, type Staff } from '../src/owner/audit';
import { requireConfirm } from '../src/owner/confirm';

const staff: Staff = { email: 'owner@x.com', role: 'owner' };
const count = async (table: string) =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
const entry = { action: 'setting.change', targetType: 'setting', targetId: 'calls_paused', reason: 'Testing the helper' };

describe('platform settings', () => {
  it('getSetting returns the default when unset and the stored value after setSettingStmt', async () => {
    expect(await getSetting(env, 'daycare_commission_default_cents')).toBe(1500);
    expect((await getSettings(env)).calls_paused).toBe(false);
    await env.DB.batch([
      setSettingStmt(env, 'daycare_commission_default_cents', 2000, 'owner@x.com', 1000),
      setSettingStmt(env, 'banner', { text: 'Hi', level: 'info', endsAt: null }, 'owner@x.com', 1000),
    ]);
    await env.DB.batch([setSettingStmt(env, 'daycare_commission_default_cents', 2500, 'owner@x.com', 2000)]);
    expect(await getSetting(env, 'daycare_commission_default_cents')).toBe(2500);
    expect(await getSetting(env, 'banner')).toEqual({ text: 'Hi', level: 'info', endsAt: null });
    expect((await getSettings(env)).daycare_real_calls_required).toBe(SETTING_DEFAULTS.daycare_real_calls_required);
  });
});

describe('auditedBatch', () => {
  it('writes the audit row and the change together', async () => {
    const before = await count('audit_log');
    await auditedBatch(env, staff, entry, [setSettingStmt(env, 'calls_paused', true, staff.email, 5)], 5);
    expect(await count('audit_log')).toBe(before + 1);
    expect(await getSetting(env, 'calls_paused')).toBe(true);
    const row = await env.DB.prepare('SELECT * FROM audit_log ORDER BY at DESC LIMIT 1').first<Record<string, unknown>>();
    expect(row).toMatchObject({ actor_email: 'owner@x.com', actor_role: 'owner', action: 'setting.change', at: 5 });
  });

  it('with a short reason writes nothing', async () => {
    const before = await count('audit_log');
    await expect(
      auditedBatch(env, staff, { ...entry, reason: ' ab ' }, [setSettingStmt(env, 'calls_paused', false, staff.email, 6)]),
    ).rejects.toMatchObject({ status: 400 });
    expect(await count('audit_log')).toBe(before);
    expect(await getSetting(env, 'calls_paused')).toBe(true);
  });

  it('rolls back the audit row when a change statement fails', async () => {
    const before = await count('audit_log');
    await expect(
      auditedBatch(env, staff, entry, [env.DB.prepare('INSERT INTO no_such_table (a) VALUES (1)')]),
    ).rejects.toThrow();
    expect(await count('audit_log')).toBe(before);
  });
});

describe('requireConfirm', () => {
  it('accepts " off " for OFF and A@B.com for a@b.com, and rejects 14 for 15', () => {
    expect(() => requireConfirm(' off ', 'OFF')).not.toThrow();
    expect(() => requireConfirm('A@B.com', 'a@b.com')).not.toThrow();
    expect(() => requireConfirm(15, 15)).not.toThrow();
    expect(() => requireConfirm(14, 15)).toThrow();
    expect(() => requireConfirm('15', 15)).toThrow();
    try {
      requireConfirm(14, 15);
    } catch (e) {
      expect((e as { status: number }).status).toBe(400);
    }
    expect(() => requireConfirm(undefined, 'OFF')).toThrow();
  });
});
