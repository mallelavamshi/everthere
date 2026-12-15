-- 0009: owner console and daycare program. Additive only: no existing column is dropped or renamed.

ALTER TABLE `user` ADD `suspended_at` integer;
ALTER TABLE `user` ADD `suspended_reason` text;

ALTER TABLE `family` ADD `suspended_at` integer;
ALTER TABLE `family` ADD `calls_paused_at` integer;
ALTER TABLE `family` ADD `daily_minutes_cap` integer;
ALTER TABLE `family` ADD `kind` text DEFAULT 'standard' NOT NULL;
ALTER TABLE `family` ADD `org_id` text;

ALTER TABLE `nanny_login` ADD `last_sign_in_at` integer;

ALTER TABLE `avatar` ADD `disabled_at` integer;
ALTER TABLE `avatar` ADD `disabled_reason` text;
ALTER TABLE `avatar` ADD `retry_of` text;
ALTER TABLE `avatar` ADD `retired_by_owner_at` integer;

ALTER TABLE `org` ADD `status` text DEFAULT 'pending' NOT NULL;
ALTER TABLE `org` ADD `licence_number` text;
ALTER TABLE `org` ADD `state` text;
ALTER TABLE `org` ADD `phone` text;
ALTER TABLE `org` ADD `website` text;
ALTER TABLE `org` ADD `director_name` text;
ALTER TABLE `org` ADD `director_email` text;
ALTER TABLE `org` ADD `rejected_reason` text;
ALTER TABLE `org` ADD `created_by_owner` integer DEFAULT 0 NOT NULL;
ALTER TABLE `org` ADD `approved_at` integer;
ALTER TABLE `org` ADD `approved_by` text;
ALTER TABLE `org` ADD `commission_cents` integer;
ALTER TABLE `org` ADD `demo_enabled` integer DEFAULT 1 NOT NULL;
ALTER TABLE `org` ADD `demo_minutes_monthly` integer;
ALTER TABLE `org` ADD `demo_topup_seconds` integer DEFAULT 0 NOT NULL;
ALTER TABLE `org` ADD `demo_topup_window_start` integer;

ALTER TABLE `revenuecat_event` ADD `family_id` text;
ALTER TABLE `revenuecat_event` ADD `type` text;
ALTER TABLE `revenuecat_event` ADD `product_id` text;
ALTER TABLE `revenuecat_event` ADD `period_type` text;
ALTER TABLE `revenuecat_event` ADD `price_usd` real;
ALTER TABLE `revenuecat_event` ADD `cancel_reason` text;
ALTER TABLE `revenuecat_event` ADD `event_at` integer;
ALTER TABLE `revenuecat_event` ADD `outcome` text;
ALTER TABLE `revenuecat_event` ADD `store_order_id` text;

ALTER TABLE `credit_guard` ADD `period_start` integer;

-- Every daycare that exists before this migration is approved.
UPDATE `org` SET `status` = 'approved', `approved_at` = CAST(strftime('%s', 'now') AS INTEGER) * 1000;

CREATE TABLE `owner_staff` (
  `email` text PRIMARY KEY NOT NULL,
  `role` text NOT NULL,
  `added_by` text NOT NULL,
  `added_at` integer NOT NULL,
  `removed_at` integer
);

CREATE TABLE `audit_log` (
  `id` text PRIMARY KEY NOT NULL,
  `at` integer NOT NULL,
  `actor_email` text NOT NULL,
  `actor_role` text NOT NULL,
  `action` text NOT NULL,
  `target_type` text,
  `target_id` text,
  `reason` text,
  `details_json` text
);
CREATE INDEX `audit_log_at_idx` ON `audit_log` (`at`);
CREATE TRIGGER `audit_log_no_update` BEFORE UPDATE ON `audit_log`
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;
CREATE TRIGGER `audit_log_no_delete` BEFORE DELETE ON `audit_log`
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;

CREATE TABLE `platform_setting` (
  `key` text PRIMARY KEY NOT NULL,
  `value_json` text NOT NULL,
  `updated_at` integer NOT NULL,
  `updated_by` text
);

CREATE TABLE `flag_review` (
  `flag_id` text PRIMARY KEY NOT NULL,
  `status` text NOT NULL,
  `note` text,
  `reviewed_by` text,
  `reviewed_at` integer
);

CREATE TABLE `plan_grant` (
  `id` text PRIMARY KEY NOT NULL,
  `family_id` text NOT NULL,
  `starts_at` integer NOT NULL,
  `ends_at` integer NOT NULL,
  `reason` text NOT NULL,
  `created_by` text NOT NULL,
  `created_at` integer NOT NULL,
  `revoked_at` integer
);
CREATE INDEX `plan_grant_family_idx` ON `plan_grant` (`family_id`);

CREATE TABLE `credit_guard_month` (
  `month` text PRIMARY KEY NOT NULL,
  `spent_usd` real DEFAULT 0 NOT NULL,
  `cap_usd` real
);

CREATE TABLE `ops_event` (
  `id` text PRIMARY KEY NOT NULL,
  `at` integer NOT NULL,
  `source` text NOT NULL,
  `kind` text NOT NULL,
  `status_code` integer,
  `route` text,
  `detail` text
);
CREATE INDEX `ops_event_source_at_idx` ON `ops_event` (`source`, `at`);

CREATE TABLE `cron_run` (
  `id` text PRIMARY KEY NOT NULL,
  `name` text NOT NULL,
  `started_at` integer NOT NULL,
  `finished_at` integer,
  `ok` integer,
  `counts_json` text
);
CREATE INDEX `cron_run_name_started_idx` ON `cron_run` (`name`, `started_at`);

CREATE TABLE `deletion_request` (
  `id` text PRIMARY KEY NOT NULL,
  `received_at` integer NOT NULL,
  `channel` text NOT NULL,
  `requester_email` text,
  `family_id` text,
  `status` text NOT NULL,
  `due_at` integer,
  `completed_at` integer,
  `note` text,
  `erase_user_ids` text
);

CREATE TABLE `cleanup_candidate` (
  `r2_key` text PRIMARY KEY NOT NULL,
  `reason` text NOT NULL,
  `size` integer,
  `found_at` integer NOT NULL,
  `deleted_at` integer
);

CREATE TABLE `family_invite` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL,
  `classroom_id` text,
  `child_name` text NOT NULL,
  `email_lc` text NOT NULL,
  `token_hash` text NOT NULL,
  `status` text NOT NULL,
  `sent_at` integer NOT NULL,
  `opened_at` integer,
  `joined_at` integer,
  `family_id` text,
  `child_id` text,
  `expires_at` integer NOT NULL,
  `resend_count` integer DEFAULT 0 NOT NULL
);
CREATE UNIQUE INDEX `family_invite_token_hash_unique` ON `family_invite` (`token_hash`);
CREATE INDEX `family_invite_email_idx` ON `family_invite` (`email_lc`);
CREATE INDEX `family_invite_org_idx` ON `family_invite` (`org_id`);

CREATE TABLE `daycare_referral` (
  `family_id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL,
  `invite_id` text,
  `joined_at` integer NOT NULL,
  `eligible` integer DEFAULT 1 NOT NULL,
  `ineligible_reason` text,
  `first_paid_at` integer,
  `real_calls` integer DEFAULT 0 NOT NULL,
  `paid_months` integer DEFAULT 0 NOT NULL,
  `status` text NOT NULL,
  `amount_cents` integer,
  `last_evaluated_at` integer
);

CREATE TABLE `daycare_ledger` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL,
  `family_id` text,
  `kind` text NOT NULL,
  `amount_cents` integer NOT NULL,
  `created_at` integer NOT NULL,
  `statement_id` text
);

CREATE TABLE `daycare_statement` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL,
  `period_month` text NOT NULL,
  `total_cents` integer NOT NULL,
  `status` text NOT NULL,
  `paid_at` integer,
  `paid_reference` text,
  `paid_by` text
);

CREATE TABLE `demo_avatar` (
  `id` text PRIMARY KEY NOT NULL,
  `source_avatar_id` text,
  `napster_agent_id` text,
  `napster_companion_id` text,
  `photo_key` text,
  `parent_title` text NOT NULL,
  `added_at` integer NOT NULL,
  `removed_at` integer
);
