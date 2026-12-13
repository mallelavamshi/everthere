import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers';
import { BACKFILL_CHILD_PROFILE_SQL } from '../src/db/backfill';
import migration0007 from '../migrations/0007_production.sql?raw';

async function seedPlan(db: D1Database, childId: string, avatarId: string, favorites: string[], never: string[]) {
  await db
    .prepare(
      `INSERT INTO comfort_plan (child_id, avatar_id, parent_title, favorites, never_topics) VALUES (?, ?, 'Mama', ?, ?)`,
    )
    .bind(childId, avatarId, JSON.stringify(favorites), JSON.stringify(never))
    .run();
}

describe('migration 0007 comfort_plan backfill', () => {
  it('uses the exported statement verbatim in the migration file', () => {
    expect(migration0007).toContain(BACKFILL_CHILD_PROFILE_SQL);
  });

  it('unions favorites and never_topics across plans into one child_profile row', async () => {
    const { env } = makeApp();
    await seedPlan(env.DB, 'c-bf1', 'a1', ['Bluey', 'dinos'], ['storms']);
    await seedPlan(env.DB, 'c-bf1', 'a2', ['dinos', 'mango'], ['storms', 'dogs']);
    await seedPlan(env.DB, 'c-bf2', 'a1', [], []);
    await env.DB.prepare(BACKFILL_CHILD_PROFILE_SQL).run();

    const row = await env.DB.prepare('SELECT * FROM child_profile WHERE child_id = ?').bind('c-bf1').first<Record<string, string>>();
    expect(new Set(JSON.parse(row!.loves!))).toEqual(new Set(['Bluey', 'dinos', 'mango']));
    expect(JSON.parse(row!.loves!)).toHaveLength(3);
    expect(new Set(JSON.parse(row!.never_topics!))).toEqual(new Set(['storms', 'dogs']));
    expect(JSON.parse(row!.people!)).toEqual([]);
    expect(row!.hard_things).toBe('');
    const empty = await env.DB.prepare('SELECT loves FROM child_profile WHERE child_id = ?').bind('c-bf2').first<{ loves: string }>();
    expect(JSON.parse(empty!.loves)).toEqual([]);
  });

  it('is safe to re-run and never overwrites an existing profile', async () => {
    const { env } = makeApp();
    await seedPlan(env.DB, 'c-bf3', 'a1', ['x'], []);
    await env.DB.prepare(`INSERT INTO child_profile (child_id, loves, updated_at) VALUES ('c-bf3', '["edited"]', 1)`).run();
    await env.DB.prepare(BACKFILL_CHILD_PROFILE_SQL).run();
    await env.DB.prepare(BACKFILL_CHILD_PROFILE_SQL).run();
    const rows = await env.DB.prepare('SELECT loves FROM child_profile WHERE child_id = ?').bind('c-bf3').all<{ loves: string }>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]!.loves).toBe('["edited"]');
  });
});
