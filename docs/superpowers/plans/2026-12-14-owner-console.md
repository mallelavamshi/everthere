# Owner console and daycare program: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the platform owner's operating console (a separate site behind Cloudflare Access) and the daycare
program: approval, emailed family invites, commission, and demo families. Add the API enforcement and parent-app
changes they need.

**Architecture:**
- **Owner API:** a Hono app (`apps/api/src/owner/`), exposed only as the named `WorkerEntrypoint` `OwnerApi` of the API
  worker. It checks the Cloudflare Access JWT and a staff role, and writes an audit row in the same D1 batch as every
  change.
- **Console:** a React site (`apps/console`) on its own Worker. It forwards `/owner-api/*` to `OwnerApi` over a service
  binding.
- **Public API and parent app:** the public API gains the enforcement gates, the daycare program routes and the error
  recording. The parent app gains the matching screens.

**Tech stack:** Cloudflare Workers, Hono 4, D1, R2, zod, vitest (`@cloudflare/vitest-pool-workers` for the API, jsdom
plus Testing Library for the console and mobile), React 19, Vite, react-router 6, TanStack Query 5, Capacitor 8
(Android).

**Spec:** `docs/superpowers/specs/2026-12-14-owner-console-design.md`. Read it; this plan argues from it, and section
numbers below (§) refer to it.

## Global constraints

- **Copy:** plain English on every console screen. Parent-app wording uses no technical terms.
- **Owner writes:** every owner write needs a `reason` of at least 5 characters, checked on the server. Every owner
  write and its `audit_log` insert run in one `DB.batch`.
- **Audit details:** ids and amounts only, never names, emails or child data.
- **Typed confirmation:** §5.4 lists each action and the text to type. The server checks `body.confirm`:
  - email values: trimmed and case-insensitive;
  - words (`OFF`, `END`, `PAUSE`, `SHOW`, `DELETE`, `RETIRE`): trimmed and case-insensitive;
  - numbers: exact.
- **Secrets:** never log, print or commit one. New secret: `EMAIL_API_KEY`. New vars:
  - `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `OWNER_EMAILS`, `OWNER_DEV_EMAIL` (`.dev.vars` only)
  - `CREDIT_GUARD_PERIOD`
  - `EMAIL_FROM`, `SUPPORT_EMAIL`
  - `APP_LINK_HOST`, `ANDROID_CERT_SHA256`
- **Hackathon stack** (top-level `wrangler.toml`, `DEMO_ENABLED=1`): behaviour unchanged.
  - daycares are auto-approved and get no demo family;
  - enrollment codes keep working;
  - the spending cap stays lifetime;
  - billing gates stay off.
- **Defaults:** commission $15 (1500 cents); a real call is at least 60 s; 3 real calls; 2 paid months; 200 demo minutes
  a month; family invites expire after 30 days; data-export media links last 7 days; `ops_event` is kept 30 days;
  cleanup candidates are uploads older than 7 days; the cap warning is at 80%.
- **Prices for estimates:** plan $39, pack $7.99, Google's share 15%. They live in `packages/shared/src/prices.ts`.
- **No outside resources:** no Cloudflare, Clerk, Napster, D1 or R2 resource is created or deleted, nothing is
  deployed, and nothing is pushed.
- **Commits:** every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Suites:** they stay green. Commands:
  - `pnpm --filter api test`, `pnpm --filter mobile test`, `pnpm --filter @everthere/shared test`,
    `pnpm --filter console test`
  - `pnpm -r typecheck`
- **Schema sync:** `apps/api/src/db/schema.ts` stays in exact sync with the migrations (enforced by
  `test/schema-sync.test.ts`).
- **Error codes:** new codes go in both `apps/api/src/http.ts` `ERROR_STATUS` and `packages/shared/src/api.ts`
  `API_ERROR_CODES`.

## Review focus

1. **A parent's Clerk token sent to the owner API.** Expected: 401. The owner API never consults Clerk, and the public
   app never routes to owner handlers. Test in Task 3 (`ownerAuth.test.ts › parent bearer token is refused`).
2. **The same action submitted twice.** A double-clicked "Grant goodwill pack" or "Mark statement paid". Expected: the
   second is refused or has no effect (one pack, one paid mark), and both attempts are audited. Tests in Task 11
   (`goodwill pack twice in 30 days is refused for support`) and Task 17 (`marking a paid statement paid again is
   refused`).
3. **An invite accepted by someone else.** A forwarded invite opened while signed in with a different, or unverified,
   email. Expected: `INVITE_WRONG_EMAIL`, the invite stays open, nothing is linked, and the response masks the address.
   Test in Task 15 (`unverified matching email is refused`).
4. **A month boundary.** A demo-minutes window or the monthly spending cap rolls over during a call or a batch of
   records. Expected: spend lands in exactly one month, the month's history row is written once, and a 31st-anchored
   demo window falls on the month's last day. Tests in Task 6 (`two records racing across the month boundary write one
   history row`) and Task 18 (`demo window anchored on the 31st`).
5. **A refund after a commission has been paid.** Expected: a negative ledger line, no deletion, the next statement nets
   it, and the referral can't re-qualify. Test in Task 17 (`refund after payout adds a clawback line`).

---

## File map

**API (`apps/api`)**
- `migrations/0009_owner_console.sql` and `src/db/schema.ts`: every new table and column (Task 1).
- `src/owner/`: the owner API.
  - `app.ts`: `createOwnerApp`, plus a role middleware.
  - `entrypoint.ts`: `OwnerApi`.
  - `accessJwt.ts`
  - `staff.ts`
  - `audit.ts`
  - `confirm.ts`
  - `routes/*.ts`, one per console area.
- `src/services/`:
  - `platform.ts`: settings
  - `gates.ts`: call and sign-in enforcement
  - `ops.ts`: health events and cron runs
  - `grants.ts`
  - `metrics.ts`
  - `exports.ts`
  - `deletionRequests.ts`
  - `cleanup.ts`
  - `daycares.ts`: status, approval
  - `email.ts`
  - `familyInvites.ts`
  - `referrals.ts`
  - `daycareDemo.ts`
- Modified:
  - `src/index.ts`: export `OwnerApi`, public status route, onError recording
  - `src/http.ts`
  - `src/env.ts`
  - `src/auth/clerk.ts`
  - `src/routes/sessions.ts`, `src/routes/orgs.ts`, `src/routes/invites.ts`, `src/routes/billing.ts`
  - `src/services/billing.ts`, `src/services/creditGuard.ts`, `src/services/nannies.ts`, `src/services/erase.ts`
  - `src/cron.ts`
  - `wrangler.toml`, `wrangler.test.toml`, `vitest.config.ts`

**Shared (`packages/shared/src`)**
- `owner.ts`: owner API request schemas and response types
- `prices.ts`
- `api.ts`: error codes, and new public response types
- `schemas.ts`: org registration fields, family invite bodies

**Console (`apps/console`, new)**
- `package.json`, `vite.config.ts`, `wrangler.toml`, `index.html`
- `src/worker.ts`: the forwarder
- `src/api.ts`
- `src/App.tsx`
- `src/ui/`: `Layout`, `ConfirmDialog`, `Table`, `Stat`, `Chart`
- `src/pages/*.tsx`
- `test/*.test.tsx`

**Mobile (`apps/mobile`)**
- `src/features/platform/`: `Banner`, `PausedScreen`, `usePlatformStatus`
- `src/features/admin/`: registration fields, `InviteFamilySheet`, `FamilyInvites`, approval states
- `src/features/invite/`: `acceptInvite`, `InvitePrompt`, `installReferrer.ts`
- `android/`: the App Links intent filter and the `InstallReferrerPlugin`
- `src/features/billing/Paywall.tsx`, `purchases.ts`: the offering id

---

### Task 1: Migration 0009 and schema

**Files:**
- Create: `apps/api/migrations/0009_owner_console.sql`, `apps/api/test/migration0009.test.ts`
- Modify: `apps/api/src/db/schema.ts`

**Interfaces:**
- Produces these tables and columns, with snake_case columns exactly as listed. Later tasks use these names.
  - **New columns on existing tables:**
    - `user`: `suspended_at INTEGER`, `suspended_reason TEXT`.
    - `family`: `suspended_at INTEGER`, `calls_paused_at INTEGER`, `daily_minutes_cap INTEGER`,
      `kind TEXT NOT NULL DEFAULT 'standard'` (`standard|daycare_demo`), `org_id TEXT`.
    - `avatar`: `disabled_at INTEGER`, `disabled_reason TEXT`, `retry_of TEXT`.
    - `org`:
      - `status TEXT NOT NULL DEFAULT 'pending'`
      - `licence_number`, `state`, `phone`, `website`, `director_name`, `director_email`, `rejected_reason`
        (all TEXT)
      - `created_by_owner INTEGER NOT NULL DEFAULT 0`
      - `approved_at INTEGER`, `approved_by TEXT`
      - `commission_cents INTEGER`
      - `demo_enabled INTEGER NOT NULL DEFAULT 1`
      - `demo_minutes_monthly INTEGER`, `demo_topup_seconds INTEGER NOT NULL DEFAULT 0`,
        `demo_topup_window_start INTEGER`
    - `revenuecat_event`: `family_id`, `type`, `product_id`, `period_type` (TEXT), `price_usd REAL`, `cancel_reason TEXT`,
      `event_at INTEGER`, `outcome TEXT` (`applied|duplicate|ignored:<reason>`).
    - `credit_guard`: `period_start INTEGER`.
  - **New tables:**
    - `owner_staff(email PK, role, added_by, added_at, removed_at)`
    - `audit_log(id PK, at, actor_email, actor_role, action, target_type, target_id, reason, details_json)`, plus
      triggers `audit_log_no_update` and `audit_log_no_delete` that `RAISE(ABORT, 'audit_log is append-only')`
    - `platform_setting(key PK, value_json, updated_at, updated_by)`
    - `flag_review(flag_id PK, status, note, reviewed_by, reviewed_at)`
    - `plan_grant(id PK, family_id, starts_at, ends_at, reason, created_by, created_at, revoked_at)`
    - `credit_guard_month(month PK TEXT 'YYYY-MM', spent_usd, cap_usd)`
    - `ops_event(id PK, at, source, kind, status_code, route, detail)`, indexed on `(source, at)`
    - `cron_run(id PK, name, started_at, finished_at, ok, counts_json)`
    - `deletion_request(id PK, received_at, channel, requester_email, family_id, status, due_at, completed_at, note)`
    - `cleanup_candidate(r2_key PK, reason, size, found_at, deleted_at)`
    - `family_invite(id PK, org_id, classroom_id, child_name, email_lc, token_hash UNIQUE, status, sent_at, opened_at,
      joined_at, family_id, child_id, expires_at, resend_count)`, indexed on `email_lc` and `org_id`
    - `daycare_referral(family_id PK, org_id, invite_id, joined_at, eligible, ineligible_reason, first_paid_at,
      real_calls, paid_months, status, amount_cents)`
    - `daycare_ledger(id PK, org_id, family_id, kind, amount_cents, created_at, statement_id)`
    - `daycare_statement(id PK, org_id, period_month, total_cents, status, paid_at, paid_reference, paid_by)`
    - `demo_avatar(id PK, source_avatar_id, napster_agent_id, napster_companion_id, photo_key, parent_title, added_at,
      removed_at)`
  - **Data change:** `UPDATE org SET status = 'approved', approved_at = <migration time ms>`, so every existing daycare
    is approved.

- [ ] **Step 1: Write the failing tests** in `test/migration0009.test.ts`:
  - `existing org rows are approved`: seed an org, re-run the 0009 `UPDATE` statement on it (the same SQL), and expect
    `status = 'approved'`.
  - `audit_log refuses update and delete`: insert a row; expect `UPDATE` and `DELETE` each to reject, matching
    `/append-only/`.
  - `new family defaults to standard kind and new org to pending`.
- [ ] **Step 2: Run** `pnpm --filter api test -- migration0009 schema-sync`. Expected: FAIL (no such column or table).
- [ ] **Step 3: Write the migration and add the matching drizzle tables and columns to `schema.ts`.**
- [ ] **Step 4: Run** `pnpm --filter api test`. Expected: all pass, including schema-sync.
- [ ] **Step 5: Commit** `feat(api): migration 0009 for the owner console and daycare program`.

### Task 2: Settings, audit and confirmation helpers

**Files:**
- Create: `apps/api/src/services/platform.ts`, `apps/api/src/owner/audit.ts`, `apps/api/src/owner/confirm.ts`,
  `apps/api/test/ownerHelpers.test.ts`
- Modify: `apps/api/src/http.ts`, `packages/shared/src/api.ts`

**Interfaces:**
- Produces:
  - **Settings:**
    - `type SettingKey = 'calls_paused' | 'banner' | 'family_daily_minutes_cap' | 'daycare_commission_default_cents' |
      'daycare_real_call_min_seconds' | 'daycare_real_calls_required' | 'daycare_paid_months_required' |
      'daycare_demo_minutes_monthly'`
    - `SETTING_DEFAULTS`: `{ calls_paused: false, banner: null, family_daily_minutes_cap: null,
      daycare_commission_default_cents: 1500, daycare_real_call_min_seconds: 60, daycare_real_calls_required: 3,
      daycare_paid_months_required: 2, daycare_demo_minutes_monthly: 200 }`
    - `type Banner = { text: string; level: 'info' | 'warning'; endsAt: number | null }`
    - `getSetting<K extends SettingKey>(env: Pick<Env,'DB'>, key: K): Promise<(typeof SETTING_DEFAULTS)[K]>`
    - `getSettings(env): Promise<typeof SETTING_DEFAULTS>`
    - `setSettingStmt(env, key, value, actorEmail, now): D1PreparedStatement`
  - **Audit:**
    - `type Staff = { email: string; role: 'owner' | 'support' }`
    - `type AuditEntry = { action: string; targetType: string; targetId: string | null; reason: string; details?:
      Record<string, string | number | boolean | null> }`
    - `auditStmt(env, actor: Staff, e: AuditEntry, now: number): D1PreparedStatement`
    - `auditedBatch(env, actor: Staff, e: AuditEntry, stmts: D1PreparedStatement[], now = Date.now()):
      Promise<D1Result[]>`: throws `INVALID` "A reason is required" when `e.reason.trim().length < 5`. The audit
      statement goes first in the batch.
  - **Confirmation:** `requireConfirm(given: unknown, expected: string | number): void`, which throws `CONFIRM_REQUIRED`.
  - **New error codes** (status), added in both lists: `CONFIRM_REQUIRED` (400), `ACCOUNT_SUSPENDED` (403),
    `CALLS_PAUSED` (503), `FAMILY_CALLS_PAUSED` (403), `AVATAR_DISABLED` (409), `FAMILY_DAILY_CAP` (409),
    `DAYCARE_NOT_APPROVED` (403), `DEMO_MINUTES_USED` (402), `INVITE_WRONG_EMAIL` (403).

- [ ] **Step 1: Write the failing tests:**
  - `getSetting returns the default when unset and the stored value after setSettingStmt`
  - `auditedBatch writes the audit row and the change together`
  - `auditedBatch with a short reason writes nothing` (both tables unchanged)
  - `auditedBatch rolls back the audit row when a change statement fails`: the change is an insert into a missing
    table; expect 0 audit rows.
  - `requireConfirm accepts " off " for OFF and A@B.com for a@b.com, and rejects 14 for 15`
- [ ] **Step 2: Run** `pnpm --filter api test -- ownerHelpers`. Expected: FAIL.
- [ ] **Step 3: Implement the helpers and the error codes.**
- [ ] **Step 4: Run** `pnpm --filter api test` and `pnpm --filter @everthere/shared test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): platform settings, audited batches, typed confirmation`.

### Task 3: Owner API: Access sign-in, staff, entrypoint

**Files:**
- Create: `apps/api/src/owner/accessJwt.ts`, `staff.ts`, `app.ts`, `entrypoint.ts`, `routes/staff.ts`
- Create: `apps/api/test/ownerAuth.test.ts`, `apps/api/test/ownerHelpers.ts` (a test JWT minter)
- Modify: `apps/api/src/index.ts` (add `export { OwnerApi } from './owner/entrypoint'`), `apps/api/src/env.ts`,
  `apps/api/wrangler.toml` (production vars `ACCESS_TEAM_DOMAIN = "REPLACE_WITH_TEAM.cloudflareaccess.com"`,
  `ACCESS_AUD = "REPLACE_WITH_AUD"`, `OWNER_EMAILS = ""`), `packages/shared/src/owner.ts`

**Interfaces:**
- Produces:
  - **Access JWT check:**
    - `type Jwks = { keys: JsonWebKey[] }`
    - `verifyAccessJwt(token: string, o: { teamDomain: string; aud: string; now: number; jwks: () =>
      Promise<Jwks> }): Promise<{ email: string }>`
    - RS256 via WebCrypto. It checks `iss === 'https://' + teamDomain`, `aud` contains `o.aud`, `exp`, `nbf` (60 s skew)
      and `kid`, and lowercases `email`. It throws on any failure.
    - `accessJwks(teamDomain)`: fetches `https://${teamDomain}/cdn-cgi/access/certs` and caches it per isolate for
      10 minutes.
  - **Staff:** `resolveStaff(env, email: string): Promise<Staff | null>`. The `OWNER_EMAILS` list (comma-separated,
    lowercased) means `owner`; otherwise the `owner_staff` row where `removed_at IS NULL`.
  - **Owner app types:**
    - `type OwnerVars = { staff: Staff }`
    - `type OwnerAppEnv = { Bindings: Env; Variables: OwnerVars }`
  - **Owner app:**
    - `type OwnerAppOptions = { verify?: (token: string, env: Env) => Promise<{ email: string }>; clerkAdmin?:
      ClerkAdmin; napster?: NapsterClient; push?: PushSender }`. Task 14 adds `email?: EmailSender` and
      `fetchVerifiedEmail`.
    - `createOwnerApp(opts?: OwnerAppOptions): Hono<OwnerAppEnv>`, with every route under `/owner/*`.
    - `requireRole(...roles: Staff['role'][]): MiddlewareHandler<OwnerAppEnv>`, which throws `FORBIDDEN`.
  - **Dev bypass:** with no `Cf-Access-Jwt-Assertion` header and `env.OWNER_DEV_EMAIL` set, the staff member is
    `{ email: OWNER_DEV_EMAIL, role: 'owner' }`. Otherwise 401, and an `ops_event` row with source `access` is inserted
    directly. Task 4 replaces that insert with `recordOps`.
  - **Entrypoint:** `class OwnerApi extends WorkerEntrypoint<Env> { fetch(req: Request): Promise<Response> }`, which
    serves `createOwnerApp()`.
  - **Routes:**
    - `GET /owner/me` → `{ email, role }`
    - `GET /owner/staff`
    - `POST /owner/staff` with `{ email, role, reason }`
    - `PATCH /owner/staff/:email` with `{ role, reason }`
    - `DELETE /owner/staff/:email` with `{ reason }`
    - Staff routes are owner-only. Removing yourself is refused with `INVALID`.
- Consumes: `auditedBatch`, `Staff` (Task 2).

- [ ] **Step 1: Write the failing tests** in `ownerAuth.test.ts`. Mint RS256 tokens with a key pair generated in the
  test (`crypto.subtle.generateKey`), and pass `jwks` through `createOwnerApp({ verify })`, which wraps
  `verifyAccessJwt`.
  - `valid token for an OWNER_EMAILS address → /owner/me is owner`
  - `valid token for a support staff row → support`; `for a removed staff row → 403`
  - `expired token / wrong aud / wrong iss / unknown kid → 401` (each case)
  - `parent bearer token is refused`: `Authorization: Bearer test:u1` with no Access header and no `OWNER_DEV_EMAIL` →
    401.
  - `the public app has no /owner routes`: `makeApp().request('/owner/me')` → 404, and `/api/owner/me` → 401 from Clerk
    auth, never owner data.
  - `support cannot add staff → 403`
  - `adding staff writes an audit row with no email in details`
- [ ] **Step 2: Run** `pnpm --filter api test -- ownerAuth`. Expected: FAIL.
- [ ] **Step 3: Implement.** Mount `onError` from `http.ts` on the owner app.
- [ ] **Step 4: Run** `pnpm --filter api test` and `pnpm --filter api typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): owner API behind Cloudflare Access with staff roles`.

### Task 4: Health recording and the health page data

**Files:**
- Create: `apps/api/src/services/ops.ts`, `apps/api/src/owner/routes/health.ts`, `apps/api/test/ops.test.ts`
- Modify: `apps/api/src/http.ts` (`onError` records 5xx), `apps/api/src/cron.ts` (`cron_run` rows, 30-day prune),
  `apps/api/src/services/notify.ts` (push counts), `apps/api/src/auth/clerkAdmin.ts`, `apps/api/src/napster/client.ts`
  call sites that already catch errors, `apps/api/src/routes/revenuecat.ts` (rejected auth)

**Interfaces:**
- Produces:
  - **Recording:**
    - `type OpsSource = 'api'|'napster'|'clerk'|'fcm'|'revenuecat'|'email'|'cron'|'access'`
    - `recordOps(env: Pick<Env,'DB'>, e: { source: OpsSource; kind: string; statusCode?: number; route?: string;
      detail?: string }, now = Date.now()): Promise<void>`. It never throws, and truncates `detail` to 200 characters.
  - **Cron runs:** `runCron<T extends Record<string, number>>(env, name: string, job: () => Promise<T>): Promise<T |
    null>` writes one `cron_run` row with ok and counts, records `cron` ops on a throw, and returns null then.
  - **Push counts:** `recordPushCounts(env, sent: number, failed: number, now)` upserts one row per counter per hour,
    with id `push_sent:<hour start ms>` or `push_failed:<hour start ms>`, `source 'fcm'`, `kind` the counter name, and
    `status_code` holding the running count.
  - **Pruning:** `pruneOps(env, now)` deletes rows older than 30 days.
  - **Route:** `GET /owner/health` returns
    `{ sources: Record<OpsSource, 'green'|'amber'|'red'>, recent: OpsEventView[], cron: { name, lastRunAt, ok }[],
    push: { day, sent, failed }[], creditGuard: { capUsd, spentUsd, period, warn, warnShare } }`. A source is red for any event in
    the last hour and amber for the last 24 hours. `push_sent` events don't count as errors.
  - `onError` records `{ source: 'api', kind: 'unhandled', statusCode: 500, route: c.req.routePath }`. `onError` gets
    the context `c` (the Hono `ErrorHandler` signature).
  - **The credit-guard part reads through `guardStatus(env, now)`,** which Task 6 adds to `creditGuard.ts`. For this
    task, add `guardStatus` with today's lifetime behaviour, returning `{ capUsd, spentUsd, period: 'lifetime', warnShare: 0.8, warn:
    spent >= 0.8 * cap }`.

- [ ] **Step 1: Write the failing tests:**
  - `an unhandled route error records an api ops_event with no body text`: the route throws `new Error('secret
    abc')`; expect `detail` not to contain `abc`. Record `kind` only; `detail` is empty for unhandled errors.
  - `runCron records ok and counts, and a throwing job records ok=0 and a cron ops_event`
  - `health colours: error 30 min ago is red, 5 h ago amber, 2 days ago green`
  - `pruneOps removes rows older than 30 days`
- [ ] **Step 2: Run** `pnpm --filter api test -- ops`. Expected: FAIL.
- [ ] **Step 3: Implement.** Wrap each existing cron job in `scheduled` in `runCron`. Call `recordOps` where Clerk,
  Napster, FCM and email failures are already caught.
- [ ] **Step 4: Run** `pnpm --filter api test`. Expected: PASS (the existing cron tests still pass).
- [ ] **Step 5: Commit** `feat(api): record errors, cron runs and push counts for the health page`.

### Task 5: Enforcement gates and the public platform status

**Files:**
- Create: `apps/api/src/services/gates.ts`, `apps/api/src/routes/platform.ts`, `apps/api/test/gates.test.ts`
- Modify:
  - `apps/api/src/auth/clerk.ts` (suspended check after `upsertUser`)
  - `apps/api/src/auth/clerk.ts` `PUBLIC_PATHS` (add `/api/platform/status`)
  - `apps/api/src/services/nannies.ts` `nannySignIn` (a suspended family gets `WRONG_LOGIN`)
  - `apps/api/src/routes/sessions.ts` (call the gate)
  - `apps/api/src/auth/acting.ts` (a suspended org's acting token is refused)
  - `apps/api/src/index.ts`
  - `packages/shared/src/api.ts` (`PlatformStatus` type)

**Interfaces:**
- Produces:
  - **Suspension:** `isSuspended(env, userId: string): Promise<boolean>` is true when the user is suspended, or is a
    parent or nanny of a suspended family.
  - **Call gate:** `assertCallAllowed(env, a: { childId: string; avatarId: string; orgId: string | null; familyCall:
    boolean; kind: 'child' | 'test'; now: number }): Promise<void>` checks in this order:
    1. `calls_paused` → `CALLS_PAUSED` "Calls are paused for a short while. Please try again soon."
    2. `orgId` and not `familyCall`, and the org's status isn't `approved` → `DAYCARE_NOT_APPROVED` "This daycare can't
       start calls yet."
    3. the family is suspended → `ACCOUNT_SUSPENDED` "This account is paused. Please contact support."
    4. `calls_paused_at` → `FAMILY_CALLS_PAUSED` "Calls are paused on this account. Please contact support."
    5. the avatar is disabled → `AVATAR_DISABLED` "This avatar isn't available right now."
    6. the daily cap (the family override, or else the setting; skipped for `kind: 'test'`) is reached → `FAMILY_DAILY_CAP`
       "Today's call time is used up. Calls can start again tomorrow."

    The daily cap compares `SUM(duration_s)` of today's (UTC) non-test sessions of the family's children, with live
    sessions counted from `started_at` to `now`, against `cap * 60`. Demo minutes are checked in Task 18.
  - **Route:** `GET /api/platform/status` → `PlatformStatus = { banner: Banner | null; callsPaused: boolean }`. An
    expired banner (`endsAt <= now`) is returned as null.
  - **Avatar views:** `lib/readyAvatars.ts` and the avatar list views return disabled avatars with `disabled: true`
    (shared types gain `disabled?: boolean`), so the app can show "Not available right now".
  - **Auth middleware:** a suspended user → `ACCOUNT_SUSPENDED` "Your account is paused. Please contact support." Two
    routes are exempt so the paused screen can still work: `GET /api/me` and `POST /api/account/delete` (check the
    exact delete path in `routes/account.ts`).

- [ ] **Step 1: Write the failing tests** in `gates.test.ts`:
  - one test per gate, each asserting its code, plus `order: paused beats suspended`;
  - `a family call through a pending daycare is allowed` (`familyCall: true`);
  - `daily cap counts a live session's elapsed time`;
  - `suspended parent gets ACCOUNT_SUSPENDED on /api/children but 200 on /api/me`;
  - `nanny of a suspended family gets the wrong-login message`;
  - `status hides an expired banner`;
  - `POST /api/sessions on a disabled avatar → 409 AVATAR_DISABLED and no Napster connection is made` (use the existing
    napster stub from `sessions.test.ts`).
- [ ] **Step 2: Run** `pnpm --filter api test -- gates`. Expected: FAIL.
- [ ] **Step 3: Implement.** In `routes/sessions.ts`, call `assertCallAllowed` right after `familyCall` is computed,
  before `assertRulesAllow`.
- [ ] **Step 4: Run** `pnpm --filter api test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): suspensions, kill switches, pause-all and daily caps at call start`.

### Task 6: Monthly spending cap

**Files:**
- Modify: `apps/api/src/services/creditGuard.ts`, `apps/api/src/routes/admin.ts` (view includes the period),
  `apps/api/src/env.ts`, `apps/api/wrangler.toml` (`CREDIT_GUARD_PERIOD = "monthly"` in `[env.production.vars]` only),
  `docs/play-store/launch-checklist.md` (it's monthly on production now)
- Test: `apps/api/test/creditGuard.test.ts`

**Interfaces:**
- Produces:
  - `monthKey(ms: number): string` (UTC `YYYY-MM`)
  - `rollMonthIfNeeded(env, now): Promise<void>`. When `CREDIT_GUARD_PERIOD === 'monthly'` and `period_start` is null
    or in an earlier month, one batch:
    1. `INSERT OR IGNORE INTO credit_guard_month (month of period_start, spent, cap)`
    2. `UPDATE credit_guard SET spent_usd = 0, period_start = <month start> WHERE period_start IS <old value>`

    The conditional update makes concurrent rolls safe.
  - `check` and `record` and `recordIfChangedStmt` callers call `rollMonthIfNeeded` first.
  - `guardStatus(env, now)` → `{ capUsd, spentUsd, period: 'lifetime'|'monthly', warn: boolean, warnShare: number }`. When it's warning
    and no `cap_warning` ops event exists this month, it records one.
  - `guardHistory(env)` → `{ month, spentUsd, capUsd }[]`, newest first, at most 12.

- [ ] **Step 1: Write the failing tests:**
  - `lifetime period never resets`
  - `monthly: a record in a new month moves spend to history and starts from 0`
  - `two records racing across the month boundary write one history row`
  - `warn at 80% records one cap_warning per month`
- [ ] **Step 2: Run** `pnpm --filter api test -- creditGuard`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter api test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): monthly spending cap on production with history and an 80% warning`.

### Task 7: Billing history, comps and minute grants

**Files:**
- Create: `apps/api/src/services/grants.ts`, `apps/api/test/grants.test.ts`
- Modify: `apps/api/src/services/billing.ts`
- Test: `apps/api/test/billing.test.ts`

**Interfaces:**
- Produces:
  - **Billing history:** `applyRevenueCatEvent` now writes `family_id, type, product_id, period_type, price_usd`
    (from `price` if numeric), `cancel_reason, event_at, outcome` on the `revenuecat_event` row. Ignored events are also
    inserted, keyed by their id with outcome `ignored:<reason>`, so a retry stays a duplicate. Malformed events with no
    id aren't stored.
  - `isRefund(ev): boolean`, which is `type === 'CANCELLATION' && cancel_reason === 'CUSTOMER_SUPPORT'`.
  - **Comps:** `activeGrant(env, familyId, at): Promise<{ id: string; startsAt: number; endsAt: number } | null>`.
  - **Allowance:** `planWindow` / `allowance` / `usageView` / `assertCanCall` use a current grant when
    `effectiveStatus` isn't usable. That gives windows anchored at `startsAt` with `PLAN_SECONDS` included, and status
    `'active'`. The view gets `comp: true` (add `comp?: boolean` to `UsageView` in shared).
  - **Statements:**
    - `grantMinutesStmts(env, familyId, minutes, grantId, now): D1PreparedStatement[]`: a `minute_pack` row with
      `store_txn_id = 'grant:' + grantId`
    - `compStmt(env, { id, familyId, startsAt, endsAt, reason, createdBy, now })`
    - `revokeGrantStmt(env, id, now)`
  - **Goodwill limit:** `goodwillUsedRecently(env, familyId, now): Promise<boolean>` is true when a `grant:goodwill:*`
    pack was added in the last 30 days. Goodwill txn ids are `grant:goodwill:<id>`.

- [ ] **Step 1: Write the failing tests:**
  - `RENEWAL stores type, period_type, price and family`
  - `ignored unknown-family event is stored with outcome ignored:family and a re-delivery is duplicate`
  - `refund is CANCELLATION with CUSTOMER_SUPPORT`
  - `comp gives a family with no plan 200 minutes and status active`
  - `store plan wins over a comp`
  - `revoked comp no longer counts`
  - `granted minutes appear as a pack in usageView`
- [ ] **Step 2: Run** `pnpm --filter api test -- billing grants`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter api test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): billing history, comps and minute grants`.

### Task 8: Overview metrics

**Files:**
- Create: `apps/api/src/services/metrics.ts`, `apps/api/src/owner/routes/overview.ts`, `packages/shared/src/prices.ts`
- Test: `apps/api/test/metrics.test.ts`

**Interfaces:**
- Produces:
  - **Prices:** `PRICES = { planUsd: 39, packUsd: 7.99, storeShare: 0.15 }` in shared.
  - **Overview:** `overview(env, { days: 7 | 30 | 90; now }): Promise<OverviewView>`, typed in shared
    `owner.ts`:
    ```
    OverviewView = {
      signupsByDay: {day,n}[]; activeFamilies7: number; activeFamilies30: number;
      trialsStarted: number; trialToPaid: number | null;
      paying: number; onTrial: number; comped: number;
      mrrGross: number; mrrNet: number; packSales: { count: number; usd: number };
      churn: number | null;
      callsByDay: {day, calls, minutes, costUsd, revenueUsd}[];
      costPerMinute: number | null; pricePerIncludedMinute: number;
      avatarBuilds: { started, ready, failed, failureRate: number | null };
      push: { sent, failed };
      daycares: { pending, approved, familiesBrought, commissionOwedCents };
      deletionOverdue: number; capWarn: boolean;
    }
    ```
  - **Exclusions:** `user.is_demo = 1`, nanny users (in `nanny_login`), families with `kind != 'standard'`, and their
    sessions. Definitions follow §6.1 exactly. Revenue per day = paying × $39 ÷ 30, plus pack sales that day. Where a
    `revenuecat_event.price_usd` exists, that day's revenue uses the sum of prices instead.
  - **Route:** `GET /owner/overview?days=30`.

- [ ] **Step 1: Write the failing tests** against a seeded world with 3 paying families, 1 trial, 1 comp, 1 demo family
  with calls, 1 nanny and 1 expired family:
  - `paying excludes trial, comp and demo`
  - `mrrNet = 3 × 39 × 0.85`
  - `demo family calls are not in callsByDay`
  - `trialToPaid counts a trial with a later NORMAL period`
  - `churn = 1 expired ÷ paying at period start`
- [ ] **Step 2: Run** `pnpm --filter api test -- metrics`. Expected: FAIL.
- [ ] **Step 3: Implement** as SQL aggregates (no per-family loops).
- [ ] **Step 4: Run** `pnpm --filter api test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): owner overview metrics`.

### Task 9: Families and people (owner routes)

**Files:**
- Create: `apps/api/src/owner/routes/families.ts`, `apps/api/test/ownerFamilies.test.ts`
- Modify: `apps/api/src/services/nannies.ts` (add `ownerResetNannyPassword(env, admin, nannyId, password)`, sharing the
  body of `resetNannyPassword`)

**Interfaces:**
- Produces:
  - **Search:** `GET /owner/search?q=` (at least 2 characters) → `{ families: {id, parentEmails, childNames}[]; people:
    {id, name, email, kind: 'parent'|'nanny'|'teacher'}[]; daycares: {id, name, status}[] }`. It matches email,
    nanny username, child name, family id or org name; at most 20 each.
  - **Family page:** `GET /owner/families/:id` → `FamilyView`, with
    - `parents`, `nannies` (username, and `lastCallAt`: the latest `comfort_session` they started, or `null`),
      `daycares`, `children` (with rules)
    - `avatars` (status, kind, approvedAt, napsterAgentId, disabledAt)
    - `plan` (`usageView` plus `effectiveStatus`)
    - `recentCalls` (20), `flags`
    - `timeline` (alerts, billing events, audit rows targeting the family or its users, merged by time, 100)
    - `suspendedAt`, `callsPausedAt`, `dailyMinutesCap`
  - **Family actions** (owner-only), all through `auditedBatch`:

| Route | Body | Typed confirmation |
|---|---|---|
| `POST /owner/families/:id/suspend` | `{reason, confirm}` | the first parent's email |
| `POST /owner/families/:id/unsuspend` | `{reason}` | none |
| `POST /owner/families/:id/calls-off` | `{reason, confirm}` | `OFF` |
| `POST /owner/families/:id/calls-on` | `{reason}` | none |
| `PUT /owner/families/:id/daily-cap` | `{minutes: number \| null, reason}` | none |

  - **User actions:**
    - `POST /owner/users/:id/suspend` with `{reason, confirm: email}` (owner)
    - `POST /owner/users/:id/unsuspend` (owner)
    - `POST /owner/users/:id/sign-out` with `{reason}` (owner and support)
    - `POST /owner/nannies/:id/reset-password` with `{reason}` (owner and support) → `{ password }`, a random
      12-character password generated on the server and returned once.
  - **Signing out on suspend:** after the batch, suspend calls `clerkAdmin.revokeSessions` for each affected user and
    records a follow-up audit row, `action: 'suspend.revoke'`, with details `{ ok: boolean }`.

- [ ] **Step 1: Write the failing tests:**
  - `search finds a family by child name and by nanny username`
  - `family view lists the nanny and the plan`
  - `suspend needs the parent email and revokes sessions` (with a fake `clerkAdmin`)
  - `support cannot suspend`
  - `reset-password returns a 12-char password and the old nanny token is refused`
  - `daily-cap null clears the override`
- [ ] **Step 2: Run** `pnpm --filter api test -- ownerFamilies`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter api test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): owner family search, family page, suspend and nanny reset`.

### Task 10: Safety queue, kill switches, ending live calls

**Files:**
- Create: `apps/api/src/owner/routes/safety.ts`, `apps/api/test/ownerSafety.test.ts`

**Interfaces:**
- Produces:
  - **Queue:** `GET /owner/safety?tab=reports|concerns&status=open|all` → items `{ flagId, sessionId, at, category,
    severity, quote, status, familyId, avatarId, childFirstName }`, with escalated items first, then by time.
    - Reports are `category = 'reported'`.
    - Concerns are `source IN ('live','post') AND severity = 'high'`.
  - **One item:** `GET /owner/flags/:id` → the item plus `context: { speaker, text }[]`, the 3 turns before and after
    the quote, from `transcript_json`. Match on the first turn containing the quote (case-insensitive); with no match,
    the last 6 turns. Audited as `flag.view`.
    - **Support staff:** may read it only when the flag is a report or a concern. That's always true here, so support
      is allowed.
  - **Review:** `POST /owner/flags/:id/review` with `{ status: 'resolved'|'dismissed'|'escalated', note, reason }`
    upserts `flag_review` (owner and support).
  - **Full transcript:** `POST /owner/sessions/:id/transcript` with `{ reason }` (owner-only) → the full transcript.
    Audited as `transcript.read`.
  - **Avatar switch:** `POST /owner/avatars/:id/disable` with `{reason, confirm:'OFF'}`, and
    `POST /owner/avatars/:id/enable` with `{reason}`. Owner-only.
  - **Ending a call:** `endLiveCall(env, napster, sessionId, now)` lives in `services/sessions.ts`. It reuses the cron's
    disconnect-then-mark path from `capOverdue` with `ended_reason = 'owner'`, and returns false if the call isn't live.
    - `POST /owner/calls/:id/end` with `{reason, confirm:'END'}`.
    - `POST /owner/calls/end-all` with `{reason, confirm:'END'}` ends every live call; its audit details hold `{ count }`.

- [ ] **Step 1: Write the failing tests:**
  - `reports tab shows a parent report with 3 turns either side`
  - `escalated items sort first`
  - `support can review but cannot read a full transcript`
  - `disable needs OFF and then session start is refused`
  - `end call disconnects Napster and marks ended_reason owner`
  - `ending an already-ended call returns { ended: false }`
- [ ] **Step 2: Run** `pnpm --filter api test -- ownerSafety`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter api test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): owner safety queue, avatar switch and ending live calls`.

### Task 11: Billing actions, avatar queue, call lists

**Files:**
- Create: `apps/api/src/owner/routes/billing.ts`, `apps/api/src/owner/routes/calls.ts`, `apps/api/test/ownerBilling.test.ts`,
  `apps/api/test/ownerCalls.test.ts`
- Modify: `apps/api/src/services/avatars.ts`: add `retryAvatar(env, napster, failed: AvatarRow, now): Promise<AvatarRow>`
  and `retireAvatarNow(env, napster, avatar, now): Promise<void>`

**Interfaces:**
- Produces:
  - **Billing reads:**
    - `GET /owner/families/:id/billing` → `{ plan, grants, packs, events: { at, label, priceUsd, outcome,
      storeOrderId? }[] }`
    - Labels come from `eventLabel(type, cancelReason, periodType)`: "Started paying", "Renewed", "Free trial
      started", "Cancelled", "Refunded by Google", "Payment problem", "Plan ended", "Minute pack bought".
    - `GET /owner/billing/errors` → the last 100 events with `outcome LIKE 'ignored:%'`.
  - **Billing actions:**

| Route | Body | Who | Notes |
|---|---|---|---|
| `POST /owner/families/:id/grant-minutes` | `{ minutes: 1..1000, reason }` | owner | |
| `POST /owner/families/:id/goodwill-pack` | `{ reason }` | owner and support | Support is refused with `INVALID` "This family had a goodwill pack in the last 30 days" when `goodwillUsedRecently` |
| `POST /owner/families/:id/comp` | `{ days: 1..365, reason, confirm: days }` | owner | |
| `POST /owner/grants/:id/revoke` | `{ reason }` | owner | |

  - **Retry and Retire (§6.5):**
    - `retryAvatar` refuses with `INVALID` "The recordings are gone. The parent needs to make a new avatar." when the
      raw keys it needs are null.
    - Otherwise it builds through the same creation path the avatar routes use. Factor that path out of
      `routes/avatars.ts` into `services/avatars.ts` as `startAvatarBuild(env, napster, input)`, with no
      `reserveCreation` call. It inserts a new row with `retry_of = failed.id`.
    - `retireAvatarNow` deletes the Napster agent and companion (each error tolerated and recorded in ops) and sets
      `status = 'retired'`. A library avatar is refused with `INVALID`.
    - `GET /owner/avatars/queue` → creating avatars, plus failed ones from the last 7 days, with
      `{ id, familyId, kind, ageMs, napsterCompanionId, napsterAgentId, canRetry }`.
    - `POST /owner/avatars/:id/retry` with `{reason}`.
    - `POST /owner/avatars/:id/retire` with `{reason, confirm:'RETIRE'}`.
    - Both are owner-only.
  - **Call lists:**
    - `GET /owner/calls/live` → `{ id, startedAt, caregiverName, childFirstName, avatarId, orgName, capMs }[]`.
    - `GET /owner/calls?from&to&familyId&orgId&avatarId&cursor` → 50 per page plus `totals: { calls, minutes,
      costUsd }`.
    - The `kind` column shows `demo` when the child's family has `kind = 'daycare_demo'`.

- [ ] **Step 1: Write the failing tests:**
  - `goodwill pack twice in 30 days is refused for support, allowed for owner`
  - `comp needs the days typed`
  - `billing events read in plain words`
  - `retry refuses when recordings are gone`
  - `retry creates a new creating row linked by retry_of and does not use a redo` (`avatar_create` quota unchanged)
  - `retire deletes the Napster agent and keeps sessions`
  - `retire refuses a demo-library avatar`
  - `live list shows only running calls`
  - `history totals match the filtered rows`
- [ ] **Step 2: Run** `pnpm --filter api test -- ownerBilling ownerCalls`. Expected: FAIL.
- [ ] **Step 3: Implement.** The avatar routes keep passing after the `startAvatarBuild` extraction.
- [ ] **Step 4: Run** `pnpm --filter api test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): owner billing actions, avatar queue and call lists`.

### Task 12: Switches and audit log reading

**Files:**
- Create: `apps/api/src/owner/routes/switches.ts`, `apps/api/src/owner/routes/audit.ts`, `apps/api/test/ownerSwitches.test.ts`

**Interfaces:**
- Produces:
  - **Reading:** `GET /owner/switches` → `{ settings: typeof SETTING_DEFAULTS, creditGuard: guardStatus, history:
    guardHistory }`.
  - **Changing** (all owner-only and audited):

| Route | Body | Notes |
|---|---|---|
| `PUT /owner/switches/cap` | `{ capUsd: number > 0, reason }` | |
| `PUT /owner/switches/calls-paused` | `{ paused: boolean, reason, confirm? }` | `confirm: 'PAUSE'` when pausing |
| `POST /owner/switches/end-all-calls` | | Alias of `/owner/calls/end-all` |
| `PUT /owner/switches/banner` | `{ banner: Banner \| null, reason, confirm? }` | `confirm: 'SHOW'` when setting one; text 1..200 characters |
| `PUT /owner/switches/maintenance` | `{ on: boolean, text?, reason, confirm? }` | Sets a warning banner and calls paused together in one batch; `confirm: 'PAUSE'` when turning it on |
| `PUT /owner/switches/settings` | `{ values: Partial<...>, reason }` | Only `family_daily_minutes_cap` and the `daycare_*` keys; zod bounds: commission 0..100000 cents, min seconds 10..600, calls 0..20, months 1..12, demo minutes 0..2000 |

  - **Audit log:** `GET /owner/audit?actor&action&targetType&targetId&from&to&cursor&format=json|csv` (owner and support).
    CSV has columns `at,actor_email,actor_role,action,target_type,target_id,reason,details_json`, RFC 4180-quoted.

- [ ] **Step 1: Write the failing tests:**
  - `pausing needs PAUSE and the status endpoint reports it`
  - `maintenance sets banner and pause in one audit row`
  - `settings rejects an unknown key and an out-of-range value`
  - `audit csv quotes commas and quotes`
- [ ] **Step 2: Run** `pnpm --filter api test -- ownerSwitches`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter api test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): owner switches and audit log`.

### Task 13: Privacy: consent, export, deletion requests, cleanup

**Files:**
- Create: `apps/api/src/services/exports.ts`, `deletionRequests.ts`, `cleanup.ts`, `apps/api/src/owner/routes/privacy.ts`,
  `apps/api/test/ownerPrivacy.test.ts`
- Modify:
  - `apps/api/src/routes/account.ts`: an in-app deletion inserts a `done` `deletion_request` with `channel 'in_app'`.
    `requester_email` is a SHA-256 hex of the lowercased email, never the address, because the account is gone.
  - `apps/api/src/services/erase.ts`: skip Napster deletion for agents in `demo_avatar` where `removed_at IS NULL`.
  - `apps/api/src/cron.ts`: daily `findCleanupCandidates`.

**Interfaces:**
- Produces:
  - **Consent:** `GET /owner/privacy/consent` → families missing `parent_consent_at` where `REQUIRE_PARENT_CONSENT === '1'`
    and the family has a child, plus per-avatar consent.
  - **Export:** `buildFamilyExport(env, familyId, now): Promise<FamilyExport>` (JSON per §6.7; media as signed links
    with a 7-day expiry, using the existing media signing in `lib/mediaKeys.ts`).
    - `POST /owner/families/:id/export` with `{ reason, confirm: email }` (owner) → JSON with `Content-Disposition:
      attachment; filename="everthere-family-<id>.json"`. Audited as `family.export`.
  - **Deletion requests:**
    - `GET /owner/deletion-requests?status=`
    - `POST /owner/deletion-requests` with `{ receivedAt, channel: 'email'|'other', requesterEmail, familyId?, note?,
      reason }`
    - `POST /owner/deletion-requests/:id/carry-out` with `{ reason, confirm }`, where `confirm` is the string
      `DELETE <email>`. It runs `eraseAccount` for each parent of `familyId` with the same deps the account route uses,
      then marks the request done.
    - `POST /owner/deletion-requests/:id/refuse` with `{ reason, note }`.
    - All owner-only. `due_at = receivedAt + 30 days`.
  - **Cleanup:**
    - `findCleanupCandidates(env, now): Promise<{ found: number }>` inserts `cleanup_candidate` rows (`INSERT OR
      IGNORE`) for:
      - (a) `upload` rows completed more than 7 days ago whose `key` no avatar row refers to (`photo_key`,
        `source_video_key`, `source_voice_key`) and no `demo_avatar.photo_key` refers to, with reason `upload never
        used`;
      - (b) raw keys of avatars with status `failed`, or `retired` with `approved_at IS NULL`, created more than 7 days
        ago, that no other avatar row refers to, with reason `avatar failed` or `avatar never approved`.
    - Size comes from `MEDIA.head(key)`. Missing objects aren't inserted.
    - `GET /owner/cleanup` → `{ dueRaw: number, overdueRaw: number, lastRun, candidates: { key, reason, size,
      foundAt }[] }`, where `deleted_at IS NULL`.
    - `POST /owner/cleanup/delete` with `{ keys: string[] (1..500), reason, confirm:'DELETE' }`. It re-checks each key
      against the rules above at delete time, deletes it from R2, sets `deleted_at` and returns `{ deleted, skipped }`.

- [ ] **Step 1: Write the failing tests:**
  - `export contains transcripts and no napster secrets`
  - `carry-out erases the family and marks done`
  - `in-app delete logs a done request with a hashed email`
  - `candidates skip a key a retired avatar still uses, an incomplete upload and a 3-day-old upload`
  - `delete re-checks and skips a key that became referenced`
  - `erasing a library avatar's source account keeps its Napster agent`
- [ ] **Step 2: Run** `pnpm --filter api test -- ownerPrivacy`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter api test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): consent records, data export, deletion requests and recording cleanup`.

### Task 14: Daycare registration, approval and gating

**Files:**
- Create: `apps/api/src/services/daycares.ts`, `apps/api/src/services/email.ts`, `apps/api/src/owner/routes/daycares.ts`,
  `apps/api/test/daycares.test.ts`
- Modify:
  - `packages/shared/src/schemas.ts`: `OrgBody` gains `licenceNumber` (1..50), `state` (2-letter US), `phone`,
    `website?`, `directorName`. These are optional on the hackathon stack; the route requires them when `DEMO_ENABLED
    === '0'`.
  - `apps/api/src/routes/orgs.ts`:
    - `POST /orgs` sets the status: `approved` when `DEMO_ENABLED !== '0'`, else `pending`.
    - `orgView` returns `status` and `rejectedReason`.
    - `POST /orgs/:id/enrollments` and the family-invite routes refuse with `DAYCARE_NOT_APPROVED` unless approved.
  - `apps/api/src/routes/invites.ts`: redeeming a staff invite to an org now records the director (unchanged
    behaviour), plus `director_invite` acceptance.
  - `apps/api/src/env.ts`: `EMAIL_API_KEY?`, `EMAIL_FROM?`, `SUPPORT_EMAIL?`, `APP_LINK_HOST?`.
  - `apps/api/src/auth/clerk.ts`: add `fetchVerifiedEmail?: (userId: string) => Promise<string | null>` to
    `CreateAppOptions` and `OwnerAppOptions`. The default reads the Clerk user's primary email and returns it lowercased
    only when its `verification.status === 'verified'`. Tests inject it.

**Interfaces:**
- Produces:
  - **Email:**
    - `type EmailMessage = { to: string; subject: string; text: string; html: string }`
    - `type EmailSender = { send(m: EmailMessage): Promise<void> }`
    - `resendSender(env, fetchImpl = fetch): EmailSender` posts `https://api.resend.com/emails` with Bearer
      `EMAIL_API_KEY` and `from: EMAIL_FROM`. With no key, it throws "Email isn't set up".
    - `CreateAppOptions` and `OwnerAppOptions` gain `email?: EmailSender`.
  - **Approval:**
    - `approveDaycare(env, orgId, actor: Staff, reason, now, deps: { email; push; demo: (orgId) => Promise<void> })`
      sets approved, audits it, then notifies the admins (a push titled "Your daycare is approved", plus an email to
      `director_email` if set), then calls `deps.demo` (Task 18 provides `createDaycareDemo`; until then pass a no-op
      from the route and wire it in Task 18).
    - `rejectDaycare(env, orgId, actor, reason, publicReason, now)`.
  - **Owner routes** (owner-only unless noted):
    - `GET /owner/daycares?status=` (owner and support)
    - `GET /owner/daycares/:id` (owner and support) → details, staff, classrooms, invites, referrals summary, demo
      usage and ledger total
    - `POST /owner/daycares` with `{ name, address, timezone, licenceNumber, state, phone, website?, directorName,
      directorEmail, commissionCents?, demoEnabled?, reason }` → an approved org with `created_by_owner = 1`, plus a
      director invite emailed (see below)
    - `POST /owner/daycares/:id/approve` with `{reason}`
    - `POST /owner/daycares/:id/reject` with `{ reason, publicReason, confirm: name }`
    - `POST /owner/daycares/:id/suspend` with `{reason, confirm: name}`, and `/unsuspend` with `{reason}`
    - `PUT /owner/daycares/:id/terms` with `{ commissionCents: number|null, demoEnabled: boolean, demoMinutesMonthly:
      number|null, reason }`
  - **Director invite:** an `invite_code` row with type `director`, payload `{ orgId, emailLc }`, 30-day expiry and a
    random token (stored as a hash in `code`). The email links to `https://${APP_LINK_HOST}/i/d/<token>`. Acceptance is
    `POST /api/invites/director/accept { token }`: the user's verified email (`fetchVerifiedEmail`) must match, else
    `INVITE_WRONG_EMAIL`. Then it makes them org admin.
  - **Gating on a suspended org:** org routes return `FORBIDDEN` for its members, and acting tokens for it are refused.

- [ ] **Step 1: Write the failing tests:**
  - `production self-signup starts pending and cannot enroll`
  - `hackathon self-signup is approved`
  - `approve notifies and calls the demo hook`
  - `reject shows the public reason in orgView`
  - `owner-created daycare is approved and emails the director` (fake `EmailSender`)
  - `director accept with the wrong email is INVITE_WRONG_EMAIL`
  - `suspended daycare's teacher gets FORBIDDEN on roster`
  - `production POST /orgs without licence is INVALID`
- [ ] **Step 2: Run** `pnpm --filter api test -- daycares`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter api test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): daycare registration, owner approval and director invites`.

### Task 15: Family invites by emailed link

**Files:**
- Create: `apps/api/src/services/familyInvites.ts`, `apps/api/src/routes/familyInvites.ts`, `apps/api/src/routes/links.ts`
  (`/i/:token`, `/i/d/:token`, `/.well-known/assetlinks.json`), `apps/api/test/familyInvites.test.ts`
- Modify:
  - `apps/api/src/routes/invites.ts`: refactor the `parent_enrollment` linking body into
    `linkChildToDaycare(env, { userId, orgId, classroomId, childName, existingChildId?, timezone, now }): Promise<{
    familyId, childId, familyIsNew: boolean, hadPlan: boolean }>`, used by both paths. With `DEMO_ENABLED === '0'`,
    redeeming a `parent_enrollment` code throws `INVITE_INVALID`.
  - `apps/api/src/index.ts`: mount the routes. `/i/*` and `/.well-known/*` sit outside `/api`; invite peek by token is
    public in `PUBLIC_PATHS`.

**Interfaces:**
- Produces:
  - **Tokens:**
    - `newInviteToken(): { token: string; hash: string }`: 32 random bytes, base64url, with a SHA-256 hex hash.
    - `maskEmail(e)`: `'p•••@gmail.com'`.
  - **Daycare-side routes** (daycare admins of an approved org):
    - `POST /api/orgs/:id/family-invites` with `{ email, childName, classroomId }` → `{ invite: FamilyInviteView }`,
      and sends the email. Subject "<Daycare> invited you to EverThere". The body names the daycare and child, and has
      the link `https://${APP_LINK_HOST}/i/<token>` and a "This wasn't meant for me" link `https://${APP_LINK_HOST}/i/<token>?not-me=1`.
    - `GET /api/orgs/:id/family-invites` → `FamilyInviteView[]`, where `FamilyInviteView = { id, emailMasked,
      childName, classroomId, status, sentAt, expiresAt }`. Status is computed as `expired` when past `expires_at`
      and not joined.
    - `POST /api/family-invites/:id/resend` mints a new token, `resend_count + 1`, and resets `expires_at`.
    - `PUT /api/family-invites/:id/email` with `{ email }` cancels the old invite and creates a new one.
    - `POST /api/family-invites/:id/cancel`.
  - **Parent-side routes:**
    - `GET /api/family-invites/mine` → open invites for my verified email: `{ id, orgName, childName }[]` (the safety
      net).
    - `POST /api/family-invites/accept` with `{ token?: string; inviteId?: string; existingChildId?: string }`. The
      verified email must equal `email_lc`, else `INVITE_WRONG_EMAIL` with message "This invite was sent to
      <masked>. Sign in with that email to accept it."
    - Accepting calls `linkChildToDaycare`, sets status `joined`, `family_id`, `child_id` and `joined_at`, and calls
      `onFamilyJoined(env, { familyId, orgId, inviteId, hadPlan, now })` from Task 17. Until Task 17, this task defines
      `onFamilyJoined` in `referrals.ts` as inserting the `daycare_referral` row (`eligible = hadPlan ? 0 : 1`,
      `ineligible_reason = 'already a customer'`, status `waiting` or `ineligible`), with `INSERT OR IGNORE` so the
      first daycare keeps the family.
  - **Link routes:**
    - `GET /i/:token` (HTML): an invalid or expired token shows "This invite has expired. Ask the daycare to send a
      new one."
      - Otherwise it sets `opened_at` and status `opened` if still `sent`.
      - Android user agent: a 302 to `https://play.google.com/store/apps/details?id=app.everthere&referrer=invite%3D<token>`.
      - Otherwise: a page saying "Open this email on your Android phone to join."
      - `?not-me=1` cancels the invite and shows "Thanks. We won't use this email again for this invite."
    - `GET /.well-known/assetlinks.json` → `[{ relation: ['delegate_permission/common.handle_all_urls'], target: {
      namespace: 'android_app', package_name: 'app.everthere', sha256_cert_fingerprints: [ANDROID_CERT_SHA256] } }]`,
      or 404 when the var is unset.

- [ ] **Step 1: Write the failing tests:**
  - `daycare creates an invite and the fake email holds the link`
  - `pending daycare cannot invite`
  - `accept with matching verified email links the child and makes a referral`
  - `unverified matching email is refused`
  - `different email is INVITE_WRONG_EMAIL with a masked address`
  - `expired token shows the expired page`
  - `android user agent is redirected to Play with the token in referrer`
  - `not-me cancels`
  - `mine lists invites for my email only`
  - `existing paying family accepting gets an ineligible referral`
  - `second daycare does not take an already referred family`
  - `production refuses a parent_enrollment code; hackathon still accepts it`
  - `resend makes the old token invalid`
- [ ] **Step 2: Run** `pnpm --filter api test -- familyInvites invites`. Expected: FAIL.
- [ ] **Step 3: Implement.** Store `token_hash` only; never log tokens.
- [ ] **Step 4: Run** `pnpm --filter api test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): family invites by emailed link tied to the parent's email`.

### Task 16: No-trial offering and roster gating

**Files:**
- Modify: `apps/api/src/routes/billing.ts`, `apps/api/src/routes/orgs.ts` (roster and dashboard), `packages/shared/src/api.ts`
- Test: `apps/api/test/org.test.ts`, `apps/api/test/plans.test.ts`

**Interfaces:**
- Produces:
  - **Offering:** `GET /api/billing/offering` → `{ offering: 'daycare' | 'default' }`. It's `daycare` when a
    `daycare_referral` row exists for the caller's family.
  - **Missing offering:** `POST /api/billing/offering-missing` records `recordOps({ source: 'revenuecat', kind:
    'offering_missing' })` at most once per user per day (existing `rate_limit` table), so a misconfigured offering
    shows on the health page.
  - **Roster gating** (only when `billingEnabled(env)`):
    - Include a child when its family's effective status is usable and not a trial (a comp counts), or when it's the
      org's demo family.
    - A child whose family has a subscription row or comp but no usable plan is included with `planEnded: true`.
    - Others are hidden.
    - Roster items gain `planEnded?: boolean` and `demo?: boolean`.

- [ ] **Step 1: Write the failing tests:**
  - `offering is daycare for an invite-joined family and default otherwise`
  - `roster hides a joined-not-paying family`
  - `roster shows a paying family`
  - `roster marks a lapsed family planEnded`
  - `hackathon roster is ungated`
- [ ] **Step 2: Run** `pnpm --filter api test -- org plans`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter api test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): no-trial offering for daycare families and paying-only roster`.

### Task 17: Commission

**Files:**
- Modify: `apps/api/src/services/referrals.ts` (from Task 15), `apps/api/src/services/billing.ts` (call
  `evaluateReferral` after an applied event), `apps/api/src/services/billing.ts` `recordUsage` (call it after usage is
  recorded for a daycare call), `apps/api/src/cron.ts` (daily `evaluateOpenReferrals`)
- Create: `apps/api/src/owner/routes/money.ts`, `apps/api/test/referrals.test.ts`

**Interfaces:**
- Produces:
  - **Evaluating one family:** `evaluateReferral(env, familyId, now): Promise<void>`.
    1. Compute `real_calls`: child sessions of the family's children with `org_id = referral.org_id`, `kind = 'child'`,
       `duration_s >= daycare_real_call_min_seconds`, and the caregiver not a parent of the child.
    2. Compute `paid_months` = NORMAL INITIAL_PURCHASE/RENEWAL events − refund events, and `first_paid_at`.
    3. Status `waiting` with all three rules met → `payable`: fix `amount_cents` (the org's `commission_cents`, or else
       the setting) and append a `commission` ledger line.
    4. Status `payable` or `paid` and a refund event newer than the payable line → `clawed_back`, and append a
       `clawback` line of −amount. A `clawed_back` referral never re-qualifies.
    5. Status `waiting` and the family's plan expired with no future periods → `void`.
    6. `eligible = 0` → no change.

    Every change runs in one batch.
  - `evaluateOpenReferrals(env, now)` covers every referral with status `waiting` or `payable`, at most 200 per run.
  - **A referral is `paid`** when its commission line is on a paid statement (set when the statement is marked paid).
  - **Owner routes:**
    - `GET /owner/daycares/:id/money` → `{ referrals: {familyId, status, realCalls, paidMonths, amountCents}[],
      unassigned: ledger lines, statements }`
    - `POST /owner/daycares/:id/statements` with `{reason}` → a statement from every line with `statement_id IS NULL`,
      `period_month = monthKey(now)`. Refused with `INVALID` when there are no lines.
    - `POST /owner/statements/:id/paid` with `{ reference: 1..100, reason, confirm: total in dollars, 2 dp string }`.
      Refused when it's already paid.

- [ ] **Step 1: Write the failing tests:**
  - `3 real calls and 2 paid months make it payable with the org's amount`
  - `a 50-second call does not count`
  - `a parent's own call does not count`
  - `demo calls do not count`
  - `ineligible family never becomes payable`
  - `refund before payout adds a clawback line and nets to 0 on the statement`
  - `refund after payout adds a clawback line`
  - `marking a paid statement paid again is refused`
  - `statement with no lines is refused`
- [ ] **Step 2: Run** `pnpm --filter api test -- referrals`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter api test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): daycare commission with clawback and statements`.

### Task 18: Demo family per daycare

**Files:**
- Create: `apps/api/src/services/daycareDemo.ts`, `apps/api/test/daycareDemo.test.ts`
- Modify:
  - `apps/api/src/services/billing.ts`: `assertCanCall`, `allowance` and `usageView` handle `family.kind = 'daycare_demo'`.
  - `apps/api/src/owner/routes/daycares.ts`: approve wires the demo; adds top-up and demo-avatar routes.
  - `apps/api/src/services/metrics.ts`: already excludes demo families; confirm with a test.

**Interfaces:**
- Produces:
  - **Creating the demo:** `createDaycareDemo(env, orgId, now): Promise<{ familyId; childId; avatarId: string | null }>`,
    skipped when `DEMO_ENABLED !== '0'` or `org.demo_enabled = 0`, and idempotent (one demo family per org). It
    creates, in one batch:
    - a user `demo-parent-<orgId>` (name "Demo parent", email `demo-parent+<orgId>@everthere.invalid`, `is_demo = 0`);
    - a family with `kind = 'daycare_demo'` and `org_id`;
    - a child "Demo child" with the org's timezone;
    - a `connection` of kind daycare, and a `classroom_child` in the org's first classroom (if any);
    - an avatar row copying the least-used `demo_avatar` (`napster_agent_id`, `napster_companion_id`, `photo_key`,
      `parent_title`) with status `approved`, and a `comfort_plan`.
  - **Demo minutes:**
    - `demoWindow(approvedAt, now)`: reuses `windowStart` and `windowEnd` from billing.
    - `demoAllowance(env, org, now)` → `{ included: monthly*60 + (topup_window_start === windowStart ?
      demo_topup_seconds : 0), used }`.
    - Running out gives `DEMO_MINUTES_USED` "Demo minutes are used up for this month."
    - A disabled demo gives `DEMO_MINUTES_USED` "The demo is switched off."
  - **Owner routes:**
    - `POST /owner/daycares/:id/demo-topup` with `{ minutes: 1..1000, reason }` sets `demo_topup_seconds` and
      `demo_topup_window_start` to the current window, adding to an existing top-up in the same window.
    - `GET /owner/demo-avatars`.
    - `POST /owner/demo-avatars` with `{ avatarId, reason }`: the avatar must be `approved`.
    - `DELETE /owner/demo-avatars/:id` with `{reason}` sets `removed_at`.
    - All owner-only.
  - **Protections:** family invites, export and `linkChildToDaycare` refuse a demo child (`INVALID`).

- [ ] **Step 1: Write the failing tests:**
  - `approval creates one demo family with a library avatar`
  - `approving twice does not duplicate`
  - `no demo on the hackathon stack`
  - `empty library creates a demo with no avatar`
  - `demo calls stop at 200 minutes and a top-up adds minutes for this window only`
  - `demo window anchored on the 31st`
  - `demo spend counts toward the credit guard`
  - `demo child cannot be exported`
- [ ] **Step 2: Run** `pnpm --filter api test -- daycareDemo`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter api test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): demo parent and child with monthly demo minutes for each approved daycare`.

### Task 19: Console scaffold: worker, API client, layout, confirm dialog

**Files:**
- Create:
  - `apps/console/package.json` (name `console`; scripts `dev`, `build`, `typecheck`, `test`)
  - `tsconfig.json`, `vite.config.ts` (jsdom tests, include `test/**/*.test.{ts,tsx}`)
  - `wrangler.toml`
  - `index.html`
  - `src/worker.ts`, `src/main.tsx`, `src/App.tsx`, `src/api.ts`
  - `src/ui/Layout.tsx`, `ConfirmDialog.tsx`, `Table.tsx`, `Stat.tsx`, `Chart.tsx`, `format.ts`
  - `test/setup.ts`, `test/worker.test.ts`, `test/confirm.test.tsx`, `test/layout.test.tsx`

**Interfaces:**
- Produces:
  - **`wrangler.toml`:** `name = "everthere-console"`, `main = "src/worker.ts"`, `[assets] directory = "dist", binding =
    "ASSETS", not_found_handling = "single-page-application"`, `[[services]] binding = "OWNER_API", service =
    "everthere-api", entrypoint = "OwnerApi"`. `[env.production]` repeats it with `name = "everthere-console-prod"` and
    `service = "everthere-api-prod"`.
  - **Worker:** `default { fetch(req, env) }`. `/owner-api/*` → `env.OWNER_API.fetch(new Request(<url with /owner-api
    replaced by /owner>, req))`, with headers passed through, including `Cf-Access-Jwt-Assertion`. Everything else →
    `env.ASSETS.fetch(req)`.
  - **API client:**
    - `class ApiError extends Error { code: string; status: number }`
    - `api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T>`, using base `/owner-api` and
      `credentials: 'same-origin'`.
    - `useMe()`: TanStack Query on `/owner-api/me`.
  - **`<Layout>`:** a left nav with Overview, Families, Daycares, Safety, Calls & avatars, Money, Switches, Privacy,
    Health, Audit log, and Staff (owner only). It shows the signed-in email and role.
  - **`<ConfirmDialog>`:** props `{ open; title; description; confirmText?: string; danger?: boolean; onConfirm: (v: {
    reason: string; confirm?: string }) => Promise<void>; onClose }`. The Confirm button is disabled until the reason
    has at least 5 characters and the typed text matches `confirmText` (case-insensitive). Server errors show in plain
    words.
  - **Dev server:** `vite.config.ts` proxies `/owner-api` to `http://localhost:8787/owner-dev`. The API's
    `wrangler dev` serves `createOwnerApp()` at `/owner-dev/*` only when `OWNER_DEV_EMAIL` is set; add that guarded
    mount in `apps/api/src/index.ts`. Add a test that `/owner-dev/me` is 404 when the var is unset.

- [ ] **Step 1: Write the failing tests:**
  - `worker forwards /owner-api/me to the binding as /owner/me with the Access header` (fake `OWNER_API`)
  - `worker serves assets for /families`
  - `confirm stays disabled until reason and typed text match`
  - `support does not see the Staff link`
  - API: `owner-dev mount is 404 without OWNER_DEV_EMAIL`
- [ ] **Step 2: Run** `pnpm --filter console test` (after `pnpm install`). Expected: FAIL.
- [ ] **Step 3: Implement.** Add `react`, `react-dom`, `react-router-dom`, `@tanstack/react-query` and
  `@everthere/shared` at the mobile app's versions. Dev dependencies: `vite`, `@vitejs/plugin-react`, `vitest`,
  `jsdom`, the `@testing-library/*` packages, `@cloudflare/workers-types` and `wrangler`, at the versions already in
  the lockfile. Style is plain CSS in `src/ui/console.css`: a neutral palette and system font.
- [ ] **Step 4: Run** `pnpm --filter console test`, `pnpm --filter console typecheck` and `pnpm --filter console
  build`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(console): owner console scaffold, Access forwarder and confirm dialog`.

### Task 20: Console: Overview and Health

**Files:**
- Create: `apps/console/src/pages/Overview.tsx`, `Health.tsx`, `test/overview.test.tsx`, `test/health.test.tsx`

**Interfaces:**
- Consumes: `OverviewView` (Task 8), `GET /owner/health` (Task 4).
- Produces: routes `/` (Overview, with a 7/30/90 switch) and `/health`.
  - **Overview:** stat tiles for paying, on trial, comped, monthly revenue (gross and after Google), churn, cost per
    minute against price per minute, daycares pending, and overdue deletions in red. Charts: signups per day, and calls
    and cost against revenue per day.
  - **Health:** one line per source with a coloured dot and words ("Working", "Problems in the last day", "Problems in
    the last hour"), recent errors, cron last runs, push counts, and the cap with its warning.

- [ ] **Step 1: Write the failing tests:**
  - `overview shows paying families and net revenue from the API`
  - `switching to 7 days refetches with days=7`
  - `overdue deletions show in red when >0`
  - `health shows "Problems in the last hour" for a red source`
- [ ] **Step 2: Run** `pnpm --filter console test`. Expected: FAIL.
- [ ] **Step 3: Implement.** `Chart.tsx` is a small inline-SVG line/bar component with no chart library.
- [ ] **Step 4: Run** `pnpm --filter console test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(console): overview and health pages`.

### Task 21: Console: Families

**Files:**
- Create: `apps/console/src/pages/Families.tsx` (search), `FamilyPage.tsx`, `test/families.test.tsx`

**Interfaces:**
- Consumes: Task 9 and Task 11 billing routes (`/owner/families/:id/billing`, grants, comp).
- Produces: routes `/families` and `/families/:id`.
  - The family page has sections for People, Children, Avatars, Plan & minutes, Billing history, Calls, Reports, and
    Timeline.
  - **Actions:**
    - Suspend and unsuspend family (confirm with the parent email)
    - Calls off and on (confirm `OFF`)
    - Daily cap
    - Per-user suspend and sign out everywhere
    - Nanny password reset (shows the password once, with a copy button and "Shown once" text)
    - Grant minutes, goodwill pack, give free days (confirm with the days), revoke grant
    - Export data (confirm with the email; downloads the file)
    - Disable an avatar (confirm `OFF`)
  - Support staff see only the actions their role allows.

- [ ] **Step 1: Write the failing tests:**
  - `search lists grouped results and links to the family`
  - `suspend sends reason and confirm and refreshes`
  - `reset password shows the new password once`
  - `support sees goodwill pack but not suspend or comp`
  - `export triggers a download`
- [ ] **Step 2: Run** `pnpm --filter console test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter console test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(console): family search and family page with actions`.

### Task 22: Console: Safety, and Calls & avatars

**Files:**
- Create: `apps/console/src/pages/Safety.tsx`, `CallsAvatars.tsx`, `test/safety.test.tsx`, `test/calls.test.tsx`

**Interfaces:**
- Consumes: Task 10 and Task 11 routes.
- Produces: routes `/safety` and `/calls`.
  - **Safety:** Reports and Concerns tabs, an item drawer with transcript context, and Resolve, Dismiss and Escalate
    with a note. Owners get "Read full call" (asks for a reason).
  - **Calls & avatars:**
    - live calls, refreshing every 15 s, each with End (confirm `END`) plus "End every call";
    - the build queue with Retry and Retire (confirm `RETIRE`), and "Use as a demo avatar" on approved avatars (Task 18
      route);
    - call history with filters and totals.

- [ ] **Step 1: Write the failing tests:**
  - `opening a report shows the turns around the quote`
  - `escalate sends status escalated`
  - `live list refetches every 15 s` (fake timers)
  - `end call needs END`
  - `retry is disabled with the recordings-gone text when canRetry is false`
- [ ] **Step 2: Run** `pnpm --filter console test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter console test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(console): safety queue, live calls, build queue and call history`.

### Task 23: Console: Switches, Staff, Audit log, Privacy

**Files:**
- Create: `apps/console/src/pages/Switches.tsx`, `Staff.tsx`, `Audit.tsx`, `Privacy.tsx`, `test/switches.test.tsx`,
  `test/audit.test.tsx`, `test/privacy.test.tsx`

**Interfaces:**
- Consumes: Task 3 (staff), Task 12, Task 13.
- Produces: routes `/switches`, `/staff`, `/audit` and `/privacy`.
  - **Switches:** monthly cap and history, pause all calls (confirm `PAUSE`), banner editor with a preview (confirm
    `SHOW`), maintenance mode, family daily cap default, and daycare defaults (commission in dollars, real-call length,
    calls needed, paid months, demo minutes).
  - **Staff:** add, change role and remove, with a note: "Also add this email to the Cloudflare Access policy, or they
    can't sign in."
  - **Audit:** filters and a CSV download.
  - **Privacy:**
    - families missing consent;
    - deletion requests (log one, carry out with `DELETE <email>`, refuse, due dates with overdue in red);
    - cleanup (due and overdue raw counts, last run, a candidate list with checkboxes, and "Delete these" with confirm
      `DELETE`).

- [ ] **Step 1: Write the failing tests:**
  - `pausing calls needs PAUSE`
  - `banner preview shows the text`
  - `commission is entered in dollars and sent in cents`
  - `audit CSV link carries the filters`
  - `carry out needs DELETE and the email`
  - `cleanup delete sends only the checked keys`
- [ ] **Step 2: Run** `pnpm --filter console test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter console test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(console): switches, staff, audit log and privacy pages`.

### Task 24: Console: Daycares and Money

**Files:**
- Create: `apps/console/src/pages/Daycares.tsx`, `DaycarePage.tsx`, `NewDaycare.tsx`, `Money.tsx`,
  `test/daycares.test.tsx`, `test/money.test.tsx`

**Interfaces:**
- Consumes: Task 14, Task 17 and Task 18 routes.
- Produces: routes `/daycares` (Pending, Approved, Rejected and Suspended tabs; pending oldest first),
  `/daycares/new`, `/daycares/:id` and `/money`.
  - **Daycare page:**
    - details;
    - Approve, Reject (public reason and confirm with the name), Suspend (confirm with the name);
    - terms (commission in dollars or "Use default", demo on or off, demo minutes);
    - demo usage and top-up;
    - invites with statuses;
    - referrals with progress ("2 of 3 calls, 1 of 2 paid months");
    - ledger and statements, with "Create statement" and "Mark paid" (reference, confirm with the amount);
    - a W-9/1099 note.
  - **Money:** the total owed per daycare, unpaid statements, and a link to each daycare.

- [ ] **Step 1: Write the failing tests:**
  - `pending tab lists oldest first`
  - `approve sends reason`
  - `reject needs the daycare name and a public reason`
  - `new daycare form sends director email and commission in cents`
  - `referral progress reads "2 of 3 calls, 1 of 2 paid months"`
  - `mark paid needs the amount typed`
- [ ] **Step 2: Run** `pnpm --filter console test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter console test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(console): daycares, approval, terms, demo and money pages`.

### Task 25: Parent app: banner, paused states, unavailable avatar

**Files:**
- Create: `apps/mobile/src/features/platform/usePlatformStatus.ts`, `Banner.tsx`, `PausedScreen.tsx`,
  `apps/mobile/test/platform.test.tsx`
- Modify: the app shell (`apps/mobile/src/shell/*`, wherever the top-level layout renders) to mount `<Banner>`; the
  API error mapping in `apps/mobile/src/lib/api.ts` (handle `ACCOUNT_SUSPENDED` by showing `PausedScreen`); the call
  start error copy (wherever `QUIET_HOURS` and `DAILY_LIMIT` are mapped today) for the new codes; the avatar picker or
  roster to show "Not available right now" when a start returns `AVATAR_DISABLED`

**Interfaces:**
- Produces:
  - `usePlatformStatus()`: TanStack Query on `GET /api/platform/status`, refetching on window focus and every 5 minutes.
  - **Banner:** shows `banner.text`, warning-coloured for `level: 'warning'`.
  - **`PausedScreen`:** "Your account is paused. Please contact support@…" (the email from `VITE_SUPPORT_EMAIL`), with
    Sign out and Delete account still reachable.
  - **New call-start messages:**
    - `CALLS_PAUSED`: "Calls are paused for a short while. Please try again soon."
    - `FAMILY_CALLS_PAUSED`: "Calls are paused on this account. Please contact support."
    - `AVATAR_DISABLED`: "This avatar isn't available right now."
    - `FAMILY_DAILY_CAP`: "Today's call time is used up. Calls can start again tomorrow."
    - `DAYCARE_NOT_APPROVED`: "This daycare can't start calls yet."
    - `DEMO_MINUTES_USED`: the server message.

- [ ] **Step 1: Write the failing tests:**
  - `banner shows the status text`
  - `no banner when null`
  - `ACCOUNT_SUSPENDED shows the paused screen with sign out`
  - `CALLS_PAUSED on start shows the pause message`
- [ ] **Step 2: Run** `pnpm --filter mobile test -- platform`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter mobile test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(mobile): announcement banner and paused-account screens`.

### Task 26: Parent app: daycare registration, approval states, roster labels

**Files:**
- Modify: the daycare creation form (find the screen that posts `/orgs`; likely under `apps/mobile/src/features/onboarding`
  or `admin/DaycareProfile.tsx`), `apps/mobile/src/features/admin/AdminHome.tsx`, the roster components
  (`apps/mobile/test/roster.test.tsx` names them)
- Test: `apps/mobile/test/admin.test.tsx`, `apps/mobile/test/roster.test.tsx`

**Interfaces:**
- Produces:
  - **Registration form fields:** licence number, state (US state select), phone, website (optional), director name.
  - **Daycare home, pending:** a card reading "Waiting for approval. We'll let you know.", with invite actions hidden.
  - **Daycare home, rejected:** "We couldn't approve this daycare: <rejectedReason>".
  - **Roster:** a "Demo" tag on demo children; "Plan ended, calls paused" on `planEnded` children, with the call
    button disabled.

- [ ] **Step 1: Write the failing tests:**
  - `registration sends licence and state`
  - `pending daycare sees the waiting card and no invite button`
  - `rejected shows the reason`
  - `demo child shows Demo`
  - `planEnded child shows the plan-ended text and no call button`
- [ ] **Step 2: Run** `pnpm --filter mobile test -- admin roster`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter mobile test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(mobile): daycare registration details, approval states and roster labels`.

### Task 27: Parent app: emailed family invites (daycare side)

**Files:**
- Create: `apps/mobile/src/features/admin/InviteFamilySheet.tsx`, `FamilyInvites.tsx`,
  `apps/mobile/test/familyInvites.test.tsx`
- Modify: `apps/mobile/src/features/admin/Enrollments.tsx` and `AdminRoutes.tsx` (on production builds,
  `VITE_DEMO_ENABLED !== '1'` or the equivalent flag the app already reads, the enroll button opens `InviteFamilySheet`,
  and `EnrollSheet` stays for the hackathon), `apps/mobile/src/lib/queries.ts`

**Interfaces:**
- Consumes: Task 15 daycare-side routes.
- Produces:
  - **`InviteFamilySheet`:** fields for the parent's email, the child's name and the classroom. Submitting shows
    "Invite sent to p•••@gmail.com".
  - **`FamilyInvites`:** a list with status words (Sent, Opened, "Joined, plan not started", Paying, Expired), plus
    Resend, "Fix email" and Cancel.

- [ ] **Step 1: Write the failing tests:**
  - `sending posts email, child and classroom`
  - `list shows "Joined, plan not started" for joined`
  - `fix email puts the new address`
  - `hackathon build still shows the code sheet`
- [ ] **Step 2: Run** `pnpm --filter mobile test -- familyInvites`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter mobile test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(mobile): daycares invite families by email`.

### Task 28: Parent app: accepting invites, App Links, install referrer, offering

**Files:**
- Create:
  - `apps/mobile/src/features/invite/installReferrer.ts`, `acceptInvite.ts`, `InvitePrompt.tsx`
  - `apps/mobile/android/app/src/main/java/app/everthere/InstallReferrerPlugin.java`
  - `apps/mobile/test/acceptInvite.test.tsx`
- Modify:
  - `apps/mobile/android/app/src/main/AndroidManifest.xml`: an `<intent-filter android:autoVerify="true">` for `https`
    host `${appLinkHost}`, path prefix `/i/`.
  - `apps/mobile/android/app/build.gradle`: `manifestPlaceholders = [appLinkHost: project.findProperty('APP_LINK_HOST')
    ?: 'everthere.invalid']`, and the dependency `com.android.installreferrer:installreferrer:2.2`.
  - `MainActivity.java`: register the plugin.
  - `apps/mobile/test/androidManifest.test.ts`
  - `apps/mobile/src/features/billing/purchases.ts` and `Paywall.tsx`: fetch `/api/billing/offering` and use
    `all[offering] ?? current`. When the requested offering is missing, it calls `POST /api/billing/offering-missing`.
  - The app's `appUrlOpen` handling (`@capacitor/app`), for `/i/<token>` and `/i/d/<token>`.

**Interfaces:**
- Produces:
  - **Install referrer:** `readInstallReferrerToken(): Promise<string | null>`. It runs on the first launch only (a flag
    in Preferences), parses `invite=<token>`, and stores it in Preferences under `pending_invite_token`.
  - **Acceptance:**
    - `acceptPendingInvite(api, opts: { existingChildId?: string })` runs after sign-in. On success it clears the token.
    - On `INVITE_WRONG_EMAIL`, it shows the server message with "Sign in with a different email".
    - When the family has children, it first shows a child picker: "Which child goes to <daycare>?" with the existing
      children plus "Add <childName>".
  - **`InvitePrompt`** (the safety net): after sign-in, `GET /api/family-invites/mine`. For each invite it shows "<Daycare>
    invited you to connect <child>" with Accept and "Not now". "Not now" hides it until the next launch.
  - **Director links** (`/i/d/<token>`): `POST /api/invites/director/accept`.

- [ ] **Step 1: Write the failing tests:**
  - `referrer invite=abc stores abc once`
  - `app link /i/abc stores abc`
  - `accept after sign-in posts the token and clears it`
  - `wrong email shows the masked message`
  - `family with children sees the child picker`
  - `prompt shows daycare and child and Not now hides it`
  - `paywall uses the daycare offering when the API says daycare`
  - `manifest has an autoVerify https filter for /i/`
- [ ] **Step 2: Run** `pnpm --filter mobile test -- acceptInvite androidManifest billing`. Expected: FAIL.
- [ ] **Step 3: Implement.** The Java plugin uses `InstallReferrerClient`, resolves `{ referrer }` or `{ referrer:
  null }`, and is never called on iOS or web (`Capacitor.getPlatform() === 'android'` guard).
- [ ] **Step 4: Run** `pnpm --filter mobile test` and `pnpm --filter mobile typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(mobile): accept daycare invites from links, the store referrer or a prompt`.

### Task 29: Docs, config placeholders, full verification

**Files:**
- Modify:
  - `docs/play-store/launch-checklist.md`: Access setup, console deploy, email provider, `daycare` offering,
    `assetlinks` fingerprint, `APP_LINK_HOST`, migration 0009 on both D1s, `OWNER_EMAILS`.
  - `docs/play-store/before-go-live.md`: the orphan-recordings item is now a console action.
  - `apps/api/wrangler.toml`: production placeholders for `APP_LINK_HOST`, `EMAIL_FROM`, `SUPPORT_EMAIL`,
    `ANDROID_CERT_SHA256` and `CREDIT_GUARD_PERIOD`.
  - `.env.example` (if present): `VITE_SUPPORT_EMAIL`.
- Create: `apps/console/README.md` (how to run it locally with `OWNER_DEV_EMAIL` in `.dev.vars`).

- [ ] **Step 1: Run every suite:**
  - `pnpm --filter api test`
  - `pnpm --filter mobile test`
  - `pnpm --filter @everthere/shared test`
  - `pnpm --filter console test`
  - `pnpm -r typecheck`
  - `pnpm --filter console build`
  - `pnpm --filter mobile build`

  Expected: all pass, with counts at or above api 618, mobile 726 and shared 40.
- [ ] **Step 2: Grep the diff for secrets and emails:** `git diff main... | grep -iE "sk_live|re_[A-Za-z0-9]{20}|@gmail"`.
  Expected: only masked examples in test copy.
- [ ] **Step 3: Commit** `docs(launch): owner console and daycare program setup steps`.
