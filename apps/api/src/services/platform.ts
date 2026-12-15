import type { Env } from '../env';

export type Banner = { text: string; level: 'info' | 'warning'; endsAt: number | null };

export const SETTING_DEFAULTS = {
  calls_paused: false,
  banner: null as Banner | null,
  family_daily_minutes_cap: null as number | null,
  daycare_commission_default_cents: 1500,
  daycare_real_call_min_seconds: 60,
  daycare_real_calls_required: 3,
  daycare_paid_months_required: 2,
  daycare_demo_minutes_monthly: 200,
};

export type SettingKey = keyof typeof SETTING_DEFAULTS;

/** One setting: the stored value, or its default when unset. */
export async function getSetting<K extends SettingKey>(env: Pick<Env, 'DB'>, key: K): Promise<(typeof SETTING_DEFAULTS)[K]> {
  const row = await env.DB.prepare('SELECT value_json FROM platform_setting WHERE key = ?').bind(key).first<{ value_json: string }>();
  return row ? (JSON.parse(row.value_json) as (typeof SETTING_DEFAULTS)[K]) : SETTING_DEFAULTS[key];
}

/** Every setting, defaults filled in. */
export async function getSettings(env: Pick<Env, 'DB'>): Promise<typeof SETTING_DEFAULTS> {
  const { results } = await env.DB.prepare('SELECT key, value_json FROM platform_setting').all<{ key: string; value_json: string }>();
  const out: Record<string, unknown> = { ...SETTING_DEFAULTS };
  for (const r of results) if (r.key in SETTING_DEFAULTS) out[r.key] = JSON.parse(r.value_json);
  return out as typeof SETTING_DEFAULTS;
}

/** Upsert statement; run it inside an audited batch. */
export function setSettingStmt(env: Pick<Env, 'DB'>, key: SettingKey, value: unknown, actorEmail: string, now: number): D1PreparedStatement {
  return env.DB
    .prepare(
      'INSERT INTO platform_setting (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by',
    )
    .bind(key, JSON.stringify(value), now, actorEmail);
}
