// Data copy for migration 0007. The SAME statement text is embedded in migrations/0007_production.sql
// (enforced by test/migration0007.test.ts). Idempotent: INSERT OR IGNORE never overwrites an existing profile.
// Only children with at least one comfort_plan row get a child_profile row; old comfort_plan columns are untouched.
export const BACKFILL_CHILD_PROFILE_SQL = `INSERT OR IGNORE INTO child_profile (child_id, loves, people, comfort_things, words, never_topics, hard_things, updated_at)
SELECT
  p.child_id,
  (SELECT json_group_array(DISTINCT j.value) FROM comfort_plan f, json_each(f.favorites) j WHERE f.child_id = p.child_id),
  '[]',
  '[]',
  '[]',
  (SELECT json_group_array(DISTINCT j.value) FROM comfort_plan n, json_each(n.never_topics) j WHERE n.child_id = p.child_id),
  '[]',
  CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM comfort_plan p
GROUP BY p.child_id;`;
