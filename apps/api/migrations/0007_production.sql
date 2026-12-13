-- 0007: production launch tables, columns and the comfort_plan -> child_profile backfill.
-- Additive only: no existing column is dropped or renamed. alert.kind and session_flag.category have no CHECK
-- constraint, so 'usage' and 'reported' need no table rebuild (enums live in schema.ts / packages/shared).

CREATE TABLE `nanny_login` (
  `user_id` text PRIMARY KEY NOT NULL,
  `family_id` text NOT NULL,
  `username` text NOT NULL,
  `username_lc` text NOT NULL,
  `password_hash` text NOT NULL,
  `created_by` text NOT NULL,
  `created_at` integer NOT NULL,
  `password_changed_at` integer
);
CREATE UNIQUE INDEX `nanny_login_username_lc_unique` ON `nanny_login` (`username_lc`);
CREATE INDEX `nanny_login_family_idx` ON `nanny_login` (`family_id`);

CREATE TABLE `child_profile` (
  `child_id` text PRIMARY KEY NOT NULL,
  `loves` text DEFAULT '[]' NOT NULL,
  `people` text DEFAULT '[]' NOT NULL,
  `comfort_things` text DEFAULT '[]' NOT NULL,
  `words` text DEFAULT '[]' NOT NULL,
  `never_topics` text DEFAULT '[]' NOT NULL,
  `hard_things` text DEFAULT '[]' NOT NULL,
  `updated_at` integer DEFAULT 0 NOT NULL
);

CREATE TABLE `child_memory` (
  `id` text PRIMARY KEY NOT NULL,
  `child_id` text NOT NULL,
  `text` text NOT NULL,
  `created_by` text NOT NULL,
  `created_at` integer NOT NULL
);
CREATE INDEX `child_memory_child_idx` ON `child_memory` (`child_id`);

CREATE TABLE `child_story` (
  `id` text PRIMARY KEY NOT NULL,
  `child_id` text NOT NULL,
  `title` text NOT NULL,
  `body` text NOT NULL,
  `created_by` text NOT NULL,
  `created_at` integer NOT NULL
);
CREATE INDEX `child_story_child_idx` ON `child_story` (`child_id`);

CREATE TABLE `child_rules` (
  `child_id` text PRIMARY KEY NOT NULL,
  `max_call_min` integer DEFAULT 10 NOT NULL,
  `calls_per_day` integer DEFAULT 3,
  `quiet_start` text,
  `quiet_end` text,
  `notify_on_start` integer DEFAULT 1 NOT NULL
);

ALTER TABLE `avatar` ADD `kind` text DEFAULT 'photo_stock' NOT NULL;
ALTER TABLE `avatar` ADD `source_video_key` text;
ALTER TABLE `avatar` ADD `source_voice_key` text;
ALTER TABLE `avatar` ADD `raw_delete_after` integer;
ALTER TABLE `avatar` ADD `gender` text;
ALTER TABLE `avatar` ADD `ethnicity` text;

CREATE TABLE `family_subscription` (
  `family_id` text PRIMARY KEY NOT NULL,
  `status` text NOT NULL,
  `is_trial` integer DEFAULT 0 NOT NULL,
  `sub_started_at` integer,
  `period_end` integer,
  `product_id` text,
  `updated_at` integer NOT NULL
);

CREATE TABLE `minute_pack` (
  `id` text PRIMARY KEY NOT NULL,
  `family_id` text NOT NULL,
  `minutes` integer NOT NULL,
  `purchased_at` integer NOT NULL,
  `store_txn_id` text NOT NULL
);
CREATE UNIQUE INDEX `minute_pack_store_txn_unique` ON `minute_pack` (`store_txn_id`);
CREATE INDEX `minute_pack_family_idx` ON `minute_pack` (`family_id`);

CREATE TABLE `usage_entry` (
  `session_id` text PRIMARY KEY NOT NULL,
  `family_id` text NOT NULL,
  `seconds` integer NOT NULL,
  `window_start` integer NOT NULL,
  `created_at` integer NOT NULL
);
CREATE INDEX `usage_entry_family_window_idx` ON `usage_entry` (`family_id`, `window_start`);

CREATE TABLE `push_token` (
  `token` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `platform` text NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE INDEX `push_token_user_idx` ON `push_token` (`user_id`);

CREATE TABLE `revenuecat_event` (
  `event_id` text PRIMARY KEY NOT NULL,
  `received_at` integer NOT NULL
);

CREATE TABLE `upload` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `key` text NOT NULL,
  `r2_upload_id` text,
  `purpose` text NOT NULL,
  `created_at` integer NOT NULL,
  `completed_at` integer
);
CREATE INDEX `upload_user_idx` ON `upload` (`user_id`);

ALTER TABLE `user` ADD `parent_consent_at` integer;
ALTER TABLE `comfort_session` ADD `max_call_ms` integer;

-- Backfill: one child_profile per child that has comfort plans (loves / never_topics = distinct union across plans).
INSERT OR IGNORE INTO child_profile (child_id, loves, people, comfort_things, words, never_topics, hard_things, updated_at)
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
GROUP BY p.child_id;
