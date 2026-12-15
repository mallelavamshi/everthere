# EverThere owner console and daycare program: design

Date: 2026-12-14. Branch: `claude/owner-console-d21ca4`, cut from `feat/production-launch` (PR #2) and kept up to date by
merging that branch (never rebasing).

Decisions the owner made are marked **(owner)**. Everything else is the designer's call, marked **(call)**, and open to
change.

## 1. Why

EverThere is a paid US Android app for parents and the daycares that look after their children. Today the owner runs it
blind: there are three token-protected API calls (`/api/admin/credit-guard` and `/api/admin/seed`), no view of families,
money, safety reports or costs, and no way to act on any of them without an engineer and a database console.

The owner asked for "not just simple admin dashboard, it should have many more controls that are appropriate and
necessary": the operating console for a paid kids' product. In practice that means being able to:

- see how the business is doing: signups, paying families, revenue against Napster cost;
- help a family: find them, see what happened, fix their plan, reset a nanny;
- keep children safe: read reports, switch off an avatar, a family or every call, end a live call;
- control cost: the spending cap, per-family caps, the global pause;
- meet privacy duties: consent records, data exports, deletion requests, recording cleanup;
- run the daycare program: approve daycares, pay them for families they bring, give them a demo;
- know when something is broken;
- prove who did what.

The daycare program grew out of this conversation and is part of the same release (section 7).

## 2. Goals, non-goals, anti-goals

**Goals**
- Every area in section 6 and section 7 ships in this release.
- Every owner action is recorded with who, what, why and when, and can't be edited or deleted afterwards.
- Owner controls can't be reached from the public internet at all.
- Plain English everywhere, for a non-engineer owner. No ids on screen except where the owner needs to copy one (Napster
  agent ids, store order numbers), and then labelled in words.

**Non-goals (this release)** (owner agreed the split)
- Editing the safety rules the avatars follow, and platform-wide blocked topics. The rules are written into every
  avatar's Napster agent when it's built (`buildAgentInstructions`, `packages/shared/src/prompt.ts`), so a change means
  re-sending instructions to every live agent.
- Runtime feature flags for billing, push, consent and demo (they stay deploy-time vars).
- Push broadcasts to parents.
- Reconciling our subscription records against RevenueCat's API.
- Daycares paying for their families (invoice billing).
- Refunds. They stay in Play Console; the console links out.

**Anti-goals: this fails even if it works when…**
- a parent or teacher login, or a leaked parent token, can reach any owner action;
- an owner action happens with no audit row, or an audit row can be changed;
- the hackathon stack (`DEMO_ENABLED=1`) breaks for the judges;
- the parents' app shows technical wording;
- a secret is printed, logged or committed;
- the console stores child names or emails inside audit details (ids only; names are looked up live, so an erased
  family leaves no personal data behind in the log).

## 3. Constraints

- **Stack.** API: Hono on Cloudflare Workers (`apps/api`), D1 (SQLite), R2, Clerk for parent logins, RevenueCat and
  Google Play for subscriptions, Napster for avatars and calls, FCM for push. Parent app: React + Capacitor
  (`apps/mobile`). Shared types and schemas: `packages/shared`.
- **Two stacks.** The hackathon deployment (top level of `apps/api/wrangler.toml`, demo on, billing off) and production
  (`[env.production]`, resources not created yet). Both run the same code.
- **Google Play sets prices.** A custom price per daycare isn't possible. What the app can do is choose which offering
  (set up in Play Console and RevenueCat) to show.
- **Google decides when a trial charges.** We can't move a Play trial's end date. So "extend a trial" in the console
  means "give free access for N days on our side" (a comp, section 6.4).
- **RevenueCat refunds** arrive as a `CANCELLATION` event with `cancel_reason = "CUSTOMER_SUPPORT"`, not as a separate
  type.
- **Today only the id and time of each RevenueCat event are stored** (`revenuecat_event`). Billing history per family
  starts on the day this ships.
- **API errors are only in Cloudflare's 3-day Workers Logs.** The health page needs the API to record its own.
- **Rules for this work:** don't create or delete Cloudflare, Clerk, Napster, D1 or R2 resources without the owner's
  OK; nothing deployed without their OK; never push without their OK; keys only in `.env` or Worker secrets.
- **Existing suites stay green:** api 618, mobile 726, shared 40 (counts as of `a5cfbc0`; they'll grow).

## 4. Approaches considered

| | How the owner signs in | Where owner actions live | Trade-off |
|---|---|---|---|
| **A. Separate console site behind Cloudflare Access** (owner picked) | Cloudflare Access in front of the site: Google sign-in, an email allow-list, 2-step verification on the Google account | A named entrypoint of the API worker that only the console worker can call, over a service binding | Owner controls aren't on the public internet. Free up to 50 users. Needs a one-time Cloudflare Zero Trust setup. |
| B. Separate console site, Clerk sign-in | The parents' Clerk with an owner allow-list and required MFA | Public `/api/owner/*` routes guarded by our own checks | One fewer service, but owner accounts live beside parent accounts, the routes are public, and required MFA may need a paid Clerk plan |
| C. Owner pages hidden in the parents' app | Clerk | Public routes | Rejected: owner code ships to every parent's phone, against the no-tech-in-the-app rule |

**Picked: A (owner).**

## 5. Architecture

### 5.1 Pieces

```
Owner's browser
   │  (Cloudflare Access: Google sign-in + allow-list, before any byte reaches our code)
   ▼
apps/console  ── Worker "everthere-console[-prod]": static React app + /owner-api/* forwarder
   │  service binding OWNER_API → entrypoint "OwnerApi" of the API worker (not reachable from the internet)
   ▼
apps/api      ── OwnerApi entrypoint: verifies the Access token again, loads the staff role, runs the action,
                 writes the audit row in the same D1 batch as the change
```

- **`apps/console`** (new): React 19 + Vite + react-router + TanStack Query, the same libraries the parent app uses.
  Desktop-first, plain and dense. It's not the parents' playful style; it's a calm working tool. Deployed as a Worker with
  static assets plus a small script that forwards `/owner-api/*` to the `OWNER_API` service binding, passing the
  `Cf-Access-Jwt-Assertion` header through untouched.
- **`OwnerApi`** (new, in `apps/api`): a `WorkerEntrypoint` class exported next to the default export, wrapping a Hono app
  of owner routes. Only a service binding can reach a named entrypoint, so the public `fetch` handler never routes to it.
- **The public API** gains:
  - a small public status endpoint (banner and paused calls);
  - the enforcement checks (suspensions, kill switches, caps, daycare approval);
  - the daycare program routes;
  - the billing-history recording;
  - the error recording.

### 5.2 Owner sign-in and roles

- **Access token check, in `OwnerApi`, on every request.**
  - The `Cf-Access-Jwt-Assertion` JWT is verified against the team's public keys (`https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`, cached per isolate), with the expected audience tag.
  - Config: `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`, as API vars.
  - A missing or invalid token gets 401 and is recorded as a health event.
- **Staff table** (`owner_staff`: email, role, added_by, added_at, removed_at). The verified email must be in it and not
  removed.
  - **Bootstrap:** emails in the API var `OWNER_EMAILS` (comma-separated) always count as owners, so the first owner can
    get in.
  - **Adding staff:** the owner adds support staff in the console, and that's audited. The console reminds them to also
    add the email to the Access policy, because Access lets nobody through who isn't on its list.
- **Roles (call):**

| Can… | owner | support |
|---|---|---|
| Read overview, families, daycares, calls, avatars, health | ✓ | ✓ |
| Read a call transcript | ✓ (reason required, audited) | only from a report in the safety queue (audited) |
| Resolve, dismiss or escalate reports | ✓ | ✓ |
| Reset a nanny's password, sign someone out everywhere | ✓ | ✓ |
| Grant a goodwill pack (60 min) | ✓ | ✓ (at most 1 per family per 30 days) |
| Grant any minutes, comp a plan | ✓ | – |
| Suspend or unsuspend a user, family or daycare; avatar and family kill switches; end a live call | ✓ | – |
| Approve or reject daycares, set commission, mark statements paid, demo minutes | ✓ | – |
| Platform switches (spending cap, family cap, pause all calls, banner) | ✓ | – |
| Data export, record or carry out a deletion request | ✓ | – |
| Manage staff | ✓ | – |

- **Local development (call):** the console's dev server proxies to `wrangler dev` of the API with a dev-only owner
  email. This is honoured only when the API var `OWNER_DEV_EMAIL` is set, and that var is only ever in `.dev.vars`,
  never in `wrangler.toml`. Tests call the `OwnerApi` app directly with a test verifier, the same way the existing tests
  inject `testVerify`.

### 5.3 Audit log

- **Table** `audit_log`: id, at, actor_email, actor_role, action, target_type, target_id, reason, details_json.
- **Append-only:** SQLite triggers `BEFORE UPDATE` and `BEFORE DELETE` on `audit_log` `RAISE(ABORT)`. No route updates or
  deletes it.
- **Same batch as the change:** every owner write runs its change and its audit insert in one `DB.batch`, so neither can
  happen without the other. Calls to outside services (Clerk session revoke, Napster disconnect, email) happen after the
  batch and record their own follow-up audit row with the outcome.
- **A reason is required on every write.** The minimum length is 5 characters, checked on the server.
- **What details hold:** ids and amounts only, never names, emails or child data (anti-goal). The console shows names by
  looking them up live.
- **Reads that touch child data** (opening a transcript, running a data export) are audited too.
- **Audit page:** filter by person, action, target and date, and export to CSV.

### 5.4 Typed confirmation

Destructive or outward actions need the owner to type a word or name in the console. The server checks it too, against
`confirm` in the body, so a script can't skip it.

| Action | What the owner types |
|---|---|
| Suspend a family or user | that family's or user's email |
| Suspend a daycare, reject a daycare | the daycare's name |
| Avatar kill switch | `OFF` |
| Family kill switch | `OFF` |
| End a live call | `END` |
| Pause all calls | `PAUSE` |
| Turn on the banner | `SHOW` |
| Data export | the family's email |
| Carry out a deletion | `DELETE` and the family's email |
| Comp a plan | the number of days |
| Mark a statement paid | the amount |

### 5.5 Settings storage

`platform_setting` (key primary key, value_json, updated_at, updated_by). Keys in this release:

- `calls_paused` (bool)
- `banner` (`{ text, level: 'info' | 'warning', endsAt | null }` or null)
- `family_daily_minutes_cap` (number or null; null means no cap)
- `daycare_commission_default_cents` (default 1500)
- `daycare_real_call_min_seconds` (default 60)
- `daycare_real_calls_required` (default 3)
- `daycare_paid_months_required` (default 2)
- `daycare_demo_minutes_monthly` (default 200)

The credit guard keeps its own table (`credit_guard`).

## 6. Control areas

### 6.1 Overview

One page of numbers and small charts, for the last 30 days by default, switchable to 7 or 90. Demo users, demo
families, the hackathon demo world and nanny logins are excluded everywhere.

| Number | Definition |
|---|---|
| Signups | New parent users per day (`user.created_at`; not nanny, not demo) |
| Active families | Families with at least one child call in the last 7 days and the last 30 days |
| Trials started | Families whose first subscription event was a trial |
| Trial → paid | Of the trials started in the period, the share that later had a paid (NORMAL) period |
| Paying families | Families whose effective status is active, grace, or cancelled but still in its period, and not on a trial |
| On trial | Families whose effective status is trial |
| Monthly revenue (estimate) | Paying families × plan price, shown gross and after Google's 15% |
| Pack sales | Minute packs bought in the period × pack price |
| Churn | Paying families that expired in the period ÷ paying families at its start |
| Calls and minutes per day | Child calls and minutes (`comfort_session`) |
| Napster cost per day | `comfort_session.cost_usd` summed per day, against estimated revenue per day, as a margin line |
| Cost per minute | Napster cost ÷ minutes, against the plan's price per included minute ($39 ÷ 200) |
| Avatar builds | Started, ready and failed per day, plus the current failure rate |
| Push | Sent and failed per day (from the new push counts, 6.9) |
| Daycares | Pending approval, approved, families brought, commission owed |

As built: calls, minutes and cost all come from `comfort_session`; `usage_ledger` is never written, so the overview does not read it.

Prices come from one shared constants file (plan $39, pack $7.99, Google's share 15%), so the estimates move with any
future price change. Once RevenueCat event prices are being recorded (6.4), the revenue line uses them where present.
**(call)**

### 6.2 Families and people

- **Search** by email, nanny username, child name, family id or daycare name. Results are grouped as Families, People
  and Daycares.
- **Family page:**
  - **People:** parents (including a second parent), nannies (with username and last sign-in) and connected daycares.
  - **Children:** name, age, and the rules each child's parents set.
  - **Avatars:** status, kind, approved date, and the Napster agent id (copyable).
  - **Plan and minutes:** status, period end, this window's minutes used and left, and packs.
  - **Activity:** recent calls (date, who started it, length, cost, summary present or not), flags and reports, and a
    single timeline of alerts, billing events and owner actions.
- **Suspend or unsuspend** a family (every parent and nanny in it) or a single user. Typed confirmation, reason, audit.
  - **New columns:** `user.suspended_at`, `user.suspended_reason` and `family.suspended_at`.
  - **Enforced in the API:** a suspended user, or any member of a suspended family, gets `ACCOUNT_SUSPENDED` from the
    auth middleware (after `upsertUser`). Nanny sign-in refuses with the existing wrong-login wording, so a suspended
    family can't be probed. Session start refuses when the child's family is suspended, whoever is calling, including a
    daycare.
  - **Suspending also signs everyone out:** it revokes the affected users' Clerk sessions (`clerkAdmin.revokeSessions`).
  - **What the user sees:** the parent app shows one plain screen: "Your account is paused. Please contact
    support@<domain>." Wording is in the app's style, with no reasons shown.
- **Reset a nanny's password.** The owner sets a temporary password and the console shows it once. This reuses the
  existing reset logic (which signs the nanny out everywhere) through a new owner path that doesn't need a parent id.
- **Sign out everywhere** for any user (Clerk revoke).

### 6.3 Safety and moderation

- **Report queue.** Two tabs:
  - **Reports:** every `session_flag` with `category = 'reported'`, the parents' "Report this reply".
  - **Concerns:** high-severity `live` and `post` flags from the AI.
  - Each item shows the quote, the transcript turns around it (3 before and 3 after, from `transcript_json`), the avatar,
    the family, and when it happened.
  - **Actions:** resolve, dismiss or escalate, each with a note. Escalated items stay on top until resolved.
  - **Storage:** `flag_review` (flag_id primary key, status `open|resolved|dismissed|escalated`, note, reviewed_by,
    reviewed_at). A flag with no row is open.
  - The family's own view of its reports is unchanged.
- **Avatar kill switch.** `avatar.disabled_at` and `disabled_reason`. Session start refuses a disabled avatar. In the app,
  the avatar shows as "Not available right now" to parents and caregivers. Reversible.
- **Family kill switch** (calls off, sign-in still works). `family.calls_paused_at`. Session start refuses for any of
  the family's children, and the parent app shows "Calls are paused on this account. Please contact support." This is
  lighter than a suspension.
- **End a live call.** From the live-calls list (6.5): drop the Napster connection (`deleteConnection`, errors ignored)
  and mark the session ended with `ended_reason = 'owner'`. This is the same path the cron uses for over-length calls.

### 6.4 Billing

- **Per family:** status, product, period end, trial or paid, this window's allowance and usage, packs, grants, and
  billing history.
- **Billing history** (new):
  - New nullable columns on `revenuecat_event`: family_id, type, product_id, period_type, price_usd, cancel_reason and
    event_at, filled in by `applyRevenueCatEvent` from now on.
  - Ignored events are stored too, with their reason (unknown family, malformed or unhandled type), so webhook problems
    show up.
  - The console lists them in plain words: "Renewed, $39.00", "Refunded by Google", "Payment problem".
- **Grants.** Every grant takes a reason and is audited.
  - **Minutes:** any number (owner), or the goodwill 60-minute pack (support, rate-limited). Stored as a `minute_pack`
    row with `store_txn_id = 'grant:<id>'`, so the existing allowance code counts it with no change.
  - **Comp a plan:** free plan access for N days.
    - New table `plan_grant` (id, family_id, starts_at, ends_at, reason, created_by, created_at, revoked_at).
    - Billing treats a family with a current grant, and no usable store plan, as active with the plan's monthly
      minutes, in windows anchored at the grant start.
    - A store plan always wins when one exists, so a comp never stacks with a paid plan.
    - **A comp counts as a plan for calls and for the daycare roster (7.3), but never as paying (call).** The overview
      shows comped families on their own line and leaves them out of paying families, revenue and churn. Commission
      counts store periods only (7.5).
  - **Extend a trial:** the console offers "Give N extra days free". It's a comp, because Google's trial date can't move
    (section 3).
- **Refunds:** a "Open in Play Console" link per order (the store order id is copyable). No refund button.
- **Billing errors:** the list of ignored and failed RevenueCat events, also shown on the health page.

### 6.5 Avatars and calls

- **Build queue:**
  - Avatars in `creating`, plus the last 7 days of `failed` ones, with age, kind, family, and the Napster companion and
    agent ids.
  - **Retry (call).** `advanceAvatar` only moves avatars still in `creating` and measures its timeout from
    `created_at`, so re-running it on a failed avatar fails again.
    - **What Retry does:** starts a fresh Napster build from the same stored recordings or photo. It creates a new
      avatar row in `creating` linked to the failed one, and the failed row stays for history.
    - **What it doesn't do:** count against the parent's monthly redo limit.
    - **When it's unavailable:** if the recordings have already been deleted, the button is disabled with "The
      recordings are gone. The parent needs to make a new avatar."
    - The console warns that a build costs Napster credit.
  - **Retire (call)** is a stronger switch than the kill switch, for an avatar that must never be used again.
    - **What it does:** deletes the Napster agent and companion and marks the row `retired`. Call history stays, linked
      to the retired row, and the app shows past calls without a picture.
    - **If it was the family's only avatar:** the parents' app shows the "make your avatar" card again.
    - It needs typed confirmation `RETIRE`.
  - Both need a reason and are audited.
- **Live calls now:** sessions still running. Each shows who started it, the child's first name, the avatar, the daycare
  if any, how long it's been running and the cap, plus an "End call" button (6.3). The list refreshes every 15 seconds.
- **Call history:**
  - **Filters:** date, family, daycare and avatar.
  - **Columns:** length, cost, kind (child, test or demo), how it ended, summary present or not, flags.
  - **Totals** for the filtered set: calls, minutes, cost.

### 6.6 Cost and platform switches

- **Spending cap (credit guard), monthly (owner).** Today the cap is a lifetime total that never resets
  (`credit_guard.spent_usd`), so once all-time spend reaches it every call stops.
  - **On production it becomes a calendar-month cap (UTC)** that resets on the 1st.
  - **Which stack resets:** the API var `CREDIT_GUARD_PERIOD` decides. It's `monthly` in `[env.production.vars]`;
    unset means lifetime, so the hackathon stack keeps today's behaviour **(call)**.
  - **How it's stored:** a new column `credit_guard.period_start`. When a check or a cost record sees a new month, it
    copies the month's spend into `credit_guard_month` (month, spent_usd, cap_usd) for history and resets the running
    total, in one batch.
  - **The console shows** this month's spend against the cap, the previous months, and lets the owner edit the cap.
  - **Warnings:** at 80% of the cap, the overview and health pages turn amber, and a `cap_warning` health event is
    recorded once per month.
  - `PUT /api/admin/credit-guard` stays for scripts and edits the same cap.
- **Per-family daily cap** (`family_daily_minutes_cap`, plus a per-family override `family.daily_minutes_cap`).
  - Session start refuses when today's call minutes for the child's family (UTC day, every kind except test) have reached
    the cap.
  - The plain message is "Today's call time is used up. Calls can start again tomorrow."
  - It's off by default **(call)**. This is separate from the parents' own calls-per-day rule.
- **Pause all calls:**
  - `calls_paused` makes session start refuse with "Calls are paused for a short while. Please try again soon."
  - Live calls continue. A separate "Also end every live call" option ends them, with its own confirmation.
- **Banner (and maintenance mode):**
  - One banner at a time: text, info or warning, and an optional end time. The parent app shows it at the top.
  - "Maintenance mode" is a preset that turns on a warning banner and pauses calls together.
  - **New public endpoint** `GET /api/platform/status` (in `PUBLIC_PATHS`): `{ banner, callsPaused }`. The app checks it
    on launch, on returning to the foreground, and every 5 minutes.

### 6.7 Privacy and compliance

- **Consent records:**
  - Per family: `user.parent_consent_at` per parent, and each avatar's consent name and time.
  - Platform-wide: a list of families missing consent where it's required.
- **Data export** (owner only, typed confirmation, audited as a read of child data):
  - **Output:** a JSON file the owner downloads and sends to the parent who asked. It holds:
    - the family's users, children, profiles, rules and avatars (no Napster secrets);
    - calls, with summaries and transcripts;
    - alerts, subscription, usage, packs, grants and billing history, and consent records.
  - **Media:** a list of signed links valid for 7 days, not embedded files **(call)**.
- **Deletion requests:**
  - **Storage:** `deletion_request` (id, received_at, channel `in_app|email|other`, requester_email, family_id,
    status `open|done|refused`, due_at = received + 30 days, completed_at, note).
  - **Automatic entries:** in-app account deletions add a `done` row automatically. Requests by email are logged by the
    owner.
  - **Carrying one out:** "Carry out" runs the existing `eraseAccount` for each parent in the family, then marks the
    request done. Typed confirmation.
  - Overdue requests show in red on the overview.
- **Recording cleanup status:**
  - The number of raw recordings due for deletion and overdue (`avatar.raw_delete_after`), and the last time the cleanup
    ran.
  - Orphaned uploads: uploads finished more than 7 days ago that no avatar refers to, and the raw files of avatars that
    failed or were never approved.
  - **Report, then the owner deletes (owner).** The daily cron only finds candidates and records them in
    `cleanup_candidate` (r2_key, reason, size, found_at, deleted_at). It deletes nothing.
    - The console lists them with the reason, for example "upload never used" or "avatar failed".
    - The owner presses "Delete these" with typed confirmation `DELETE`. That deletes the listed R2 objects and records
      the outcome, and it's audited.
    - This closes the "Raw recordings with no avatar" item in `docs/play-store/before-go-live.md`.
  - **What's never a candidate:** an object referred to by any avatar row (current, retired or demo-library), any upload
    not yet completed, any upload younger than 7 days, and the selfie a redo reuses. The candidate query is checked
    against each of these in tests.

### 6.8 Ops health

- **New table** `ops_event` (id, at, source `api|napster|clerk|fcm|revenuecat|email|cron|access`, kind, status_code,
  route, detail).
  - **What's recorded:** API 5xx and unexpected errors (from Hono `onError`), failed outside calls (Napster, Clerk, FCM,
    email), rejected RevenueCat webhooks, and failed Access token checks.
  - **What's never recorded:** request bodies, tokens or personal data. `detail` holds error codes only.
  - **Retention:** 30 days, pruned by the daily cron.
- **New table** `cron_run` (name, started_at, finished_at, ok, counts_json). Each cron job writes one row per run.
- **Health page:**
  - A green, amber or red line per source (red for any error in the last hour, amber for the last 24 hours).
  - The most recent errors, the last run of each cron job, and push sent and failed counts.
  - The spending cap's state.
  - **Counts storage:** push counts go in `ops_event` rows of kind `push_sent` and `push_failed`, aggregated per hour
    **(call)**.

### 6.9 Access and audit

Sections 5.2 to 5.4, plus a staff page (owner only) to add support staff, change roles and remove people.

### 6.10 Communications

The banner (6.6) is the in-app announcement for this release. Push broadcasts are later (owner agreed).

## 7. Daycare program

### 7.1 Registration and approval (owner)

- **Self-signup:**
  - Any signed-in parent can register a daycare from the app, as today, but it now starts as `pending`.
  - The form asks for: daycare name, state licence number, state, address, phone, website (optional) and the director's
    name.
  - **While pending:** the daycare can set up classrooms and staff, but can't invite families or start calls. The
    daycare screens show "Waiting for approval. We'll let you know."
- **Owner review** in the console: the details plus who registered it. Approve, or reject with a plain reason the
  daycare sees. Both are audited. Approval sends the director a push and an email.
- **Owner-created daycares** are `approved` at once.
  - The owner enters the details and the director's email. We email the director an admin invite link that only works
    for that email (the same mechanism as 7.2).
  - At the same time the owner sets the commission and demo settings.
- **New `org` columns:** status `pending|approved|rejected|suspended`, licence_number, state, phone, website,
  director_name, director_email, created_by_owner (0/1), approved_at, approved_by, rejected_reason,
  commission_cents (null means the default), demo_enabled, demo_minutes_monthly (null means the default) and
  demo_topup_seconds.
- **Existing daycares** are set to `approved` by the migration, so nothing breaks.
- **Hackathon stack:** new daycares there are approved automatically (`DEMO_ENABLED=1`), so the judges' path never waits.
  No demo family is created there **(call)**: the judges already have the seeded demo world, and a demo family per
  judge-made daycare would add Napster spend.
- **Suspending a daycare** (owner): its staff lose daycare access (org routes and acting tokens refuse) and its calls
  are refused. Families are unaffected.

### 7.2 Inviting families by emailed link (owner)

- **The daycare sends the invite** (approved daycares only). It enters the parent's email, the child's name and the
  classroom, and we send the email.
  - **Storage:** a new `family_invite` table (id, org_id, classroom_id, child_name, email_lc, token_hash, status
    `sent|opened|joined|paying|expired|cancelled`, sent_at, opened_at, joined_at, family_id, child_id, expires_at = sent
    + 30 days, resend_count).
  - The token is random; only its hash is stored.
- **The link is** `https://<domain>/i/<token>`.
  - **App installed:** Android App Links open it straight in the app. This needs `/.well-known/assetlinks.json` on the
    domain and an auto-verified intent filter.
  - **App not installed:** the page sends the parent to the Play Store with `referrer=invite%3D<token>`. On first launch,
    the app reads the Install Referrer (a small Capacitor plugin around the Play Install Referrer library) and keeps the
    token.
  - **On a desktop browser:** the page says to open the email on the Android phone.
- **The invite belongs to the email address.** It's accepted only when the signed-in parent's verified primary email
  (from Clerk) equals the invited email.
  - **Wrong account:** if the parent is signed in with another email, the app says "This invite was sent to
    p•••@gmail.com. Sign in with that email to accept it." The address is masked.
- **Safety net, with the parent's say (call):** when a parent signs in, or opens the app, and has open invites for
  their verified email, the app shows "Little Sprouts Daycare invited you to connect Mia" with Accept and "Not now". It
  isn't attached silently, because linking a daycare to a child needs the parent's yes. Accepting here is the same as
  accepting from the link, and it's the moment the "new family" rule is checked.
- **What accepting does:** the same linking the code-based enrollment does today.
  - It creates the family if needed, creates or picks the child, and adds the daycare connection and classroom.
  - If the family already has children, the parent picks which child the daycare means, or adds a new one, as the
    existing enrollment flow does.
- **Status list:** the daycare sees Sent, Opened, Joined, Paying and Expired per invite, and can resend or fix the
  email. Fixing the email cancels the old invite and sends a new one.
- **Only route (owner):**
  - On production (`DEMO_ENABLED=0`), code-based `parent_enrollment` invites are refused. The daycare's enroll screen
    becomes the email form.
  - On the hackathon stack, codes keep working **(call)**.
  - Staff (teacher) invites keep using codes on both stacks (owner). Owner-created daycares' directors get the
    emailed admin link (7.1), because the owner has no other way to hand them a code.
- **Email sending:**
  - Through a small `EmailSender` interface, injectable like `clerkAdmin`, so tests never send.
  - The first implementation is Resend's HTTP API **(call; Postmark is a one-file swap)**. Secret: `EMAIL_API_KEY`.
    Var: `EMAIL_FROM`.
  - **Two templates in this release:** family invite and director invite. Plain text plus simple HTML. Each names the
    daycare and has a "This wasn't meant for me" link that cancels the invite.

### 7.3 What a daycare sees of a family (owner)

- **Joined and paying:** a family shows on the daycare's roster and dashboard only once it has joined through the
  invite and has a paid plan. That means effective status active, grace, or cancelled but still in its period, and not
  on a trial.
- **Before that:** the invite list shows the family as "Joined, plan not started", and the daycare can't call that
  child.
- **Plan ended (call, from the conversation):** if a paying family's plan lapses, the child stays on the roster marked
  "Plan ended, calls paused", so teachers aren't confused. Calls are already refused by the plan check that PR #2 added.

### 7.4 No trial for daycare families (owner)

- **Which offering the app shows:** the API tells the app which offering to use. `GET /api/billing/offering` returns
  `{ offering: 'default' | 'daycare' }`, and it's `daycare` when the family joined through a daycare invite.
- **The `daycare` offering** is the same $39 plan through a base plan or offer with no free trial. The owner sets it up
  in Play Console and RevenueCat (section 10).
- **The app requests that offering by id.** If it's missing, the app does not fall back to the default (that would sell the trial): the family sees "Plans aren't available right now" and the health page
  shows an error, so a misconfiguration is visible, not silent.
- **Families who sign up directly** keep the 7-day trial.

### 7.5 Commission (owner)

- **The amount:** a flat amount per qualifying family. The default lives in `daycare_commission_default_cents` (call:
  $15), and the owner can override it per daycare.
- **Storage:** `daycare_referral` (family_id primary key, org_id, invite_id, joined_at, eligible 0/1, ineligible_reason,
  first_paid_at, real_calls, paid_months, status `waiting|qualified|payable|paid|clawed_back|void`, amount_cents fixed
  when it becomes payable, statement_id).
- **A family qualifies when all three rules (owner) hold:**
  1. **New family.** When it accepted the invite, the family had no `family_subscription` row and no bought pack.
     Otherwise it's `eligible = 0` with the reason "already a customer". The first daycare to sign a family keeps it.
  2. **Real calls.** At least `daycare_real_calls_required` (3) child calls started by that daycare (teacher or
     classroom tablet), each at least `daycare_real_call_min_seconds` (60 s) long. Demo calls never count.
  3. **Paid months.** At least `daycare_paid_months_required` (2) paid periods. This counts INITIAL_PURCHASE and RENEWAL
     events with `period_type = 'NORMAL'` from the new billing history.
- **Refunds:** a refund (`CANCELLATION` with `cancel_reason = 'CUSTOMER_SUPPORT'`) of one of the counted periods takes
  the commission back.
  - **Before a statement is paid:** the referral goes back to `waiting` (it can re-qualify), or to `void` if the plan
    ended.
  - **After it's paid:** a negative line goes on the daycare's next statement.
- **When the rules are checked:** the daily cron re-evaluates open referrals, and a RevenueCat event or a call finishing
  re-evaluates that one family.
- **Ledger:** `daycare_ledger` (id, org_id, family_id, kind `commission|clawback`, amount_cents, created_at,
  statement_id). It's append-only: a clawback is a negative line, never a deletion.
- **Monthly statements:** `daycare_statement` (id, org_id, period_month, total_cents, status `open|paid`, paid_at,
  paid_reference, paid_by). A statement takes every ledger line not yet on a statement.
  - The console lists payable lines and clawbacks per daycare per month.
  - The owner pays outside the app and marks the statement paid with a reference such as "PayPal 2026-01-05". Typed
    confirmation.
  - **No bank or tax details are stored.** The console notes that US daycares need a W-9 and, past the IRS threshold, a
    1099.

### 7.6 Demo parent and child per daycare (owner)

- **What gets created on approval:** a demo family for the daycare with a demo parent user, a demo child named "Demo
  child", and a ready avatar. The demo child is connected to the daycare and its first classroom.
  - The demo parent can't sign in; it's an internal user with no Clerk account **(call)**.
  - **New columns:** `family.kind = 'standard' | 'daycare_demo'` and `family.org_id`.
- **Demo avatars are shared (call, from the conversation).** The owner makes a few stock-photo avatars once, in the
  parents' app with their own test account, then marks each one "Use as a demo avatar" from the console's avatar list.
  - **Storage:** `demo_avatar` (id, source_avatar_id, napster_agent_id, napster_companion_id, photo_key, parent_title,
    added_at, removed_at).
  - **Protection:** an avatar in the library can't be retired, and erasing its source account skips deleting its Napster
    agent and companion.
  - Each daycare's demo parent gets an avatar row pointing at one library agent.
  - Erasing a demo family never deletes a shared Napster agent.
  - If the library is empty when a daycare is approved, the demo is created without an avatar and the console flags it.
- **Minutes refill monthly (owner):** `daycare_demo_minutes_monthly` (200), in monthly windows from the approval date.
  Unused minutes don't roll over **(call)**.
  - **Top-ups:** the owner can add minutes (`demo_topup_seconds`, for the current window) or switch the demo off.
  - **When minutes run out:** demo calls are refused with "Demo minutes are used up for this month."
- **What demo calls do and don't count toward:**
  - They count toward the spending cap, because Napster charges for them.
  - They never count toward commission, family minutes or business numbers.
  - The demo child can't be invited, exported or turned into a real child.
- **In the daycare's roster:** the demo child is labelled "Demo".

### 7.7 Daycares in the console

- **Lists:** pending (oldest first), approved, rejected and suspended.
- **Daycare page:**
  - **Details:** registration details, staff and classrooms.
  - **Invites:** each with its status.
  - **Families:** those it brought, with each referral's progress, for example "2 of 3 calls, 1 of 2 paid months".
  - **Commission and statements.**
  - **Demo:** minutes used, left and topped up; the demo on or off.
  - **Actions:** approve, reject, suspend, set commission, demo top-up.

## 8. Changes outside the console

**API (`apps/api`)**
- **Migration `0009_owner_console.sql`:** every new table and column above, the audit triggers, and existing orgs set to
  approved. `schema.ts` stays in sync (the schema-sync test enforces it).
- **Enforcement at session start, in this order:**
  1. calls paused (platform)
  2. daycare suspended or not approved (daycare calls)
  3. family suspended or calls off
  4. avatar disabled
  5. per-family daily cap
  6. demo minutes (demo child)

  Then the existing rules and the plan check. Each refusal is a plain-English `apiError` code the app already knows how
  to show, or a new one with app wording.
- **Other API changes:**
  - Auth middleware: the suspended-user check.
  - Nanny sign-in: suspended families are refused.
  - Org routes: daycare status gating.
  - RevenueCat: recording the billing history.
  - Hono `onError`: health recording.
  - Cron: cleanup sweep, referral re-checks, `ops_event` pruning, `cron_run` rows.
- **New public routes:**
  - `GET /api/platform/status`
  - `GET /api/billing/offering`
  - the daycare `family_invite` routes (create, list, resend, fix email, cancel)
  - invite acceptance by token, and auto-attach by email
  - the director-invite acceptance
  - the `/i/<token>` landing page and `/.well-known/assetlinks.json` (served by the web worker that serves the parent
    web build, or the API: builder's choice)

**Parent app (`apps/mobile`)** (no technical wording)
- banner at the top of every screen;
- "account paused" and "calls paused" screens and messages;
- avatar "Not available right now";
- the paywall uses the offering the API returns;
- daycare registration form fields, and the "Waiting for approval" and rejected states;
- the email invite form replaces the code enrollment sheet (production);
- the invite list with statuses, resend and fix;
- roster gating with "Plan ended, calls paused" and the "Demo" label;
- App Links intent filter, Install Referrer plugin, invite acceptance, including the wrong-email message and the child
  picker.

**Shared (`packages/shared`)**
- request and response schemas for the new public routes and the owner API;
- new error codes;
- the price constants used by the overview.

## 9. Testing

- **API:** vitest in the Workers pool, as today.
  - Every owner route: its role check, its typed-confirmation check, and its audit row written in the same batch.
  - The audit triggers refuse UPDATE and DELETE.
  - Each enforcement check at session start.
  - Billing-history recording.
  - Comp grants in the allowance.
  - The full referral lifecycle, including the refund clawback before and after payment.
  - Demo minutes windows.
  - Invite email matching, auto-attach and expiry.
  - Offering choice.
  - The cleanup sweep, using fake R2 listings.
  - Access token verification, with a locally signed test JWT and keys.
- **Console:** vitest with Testing Library and mocked fetch, one test file per page, covering:
  - what shows;
  - that destructive actions need the typed confirmation and a reason;
  - that support staff don't see owner-only actions.
- **Mobile:** tests for every new screen state and the invite flows, plus the existing suite.
- **Shared:** schema tests for the new types.
- **Done** means all four suites pass, and so does typecheck for every package.

## 10. What the owner does outside the code (nothing here is done without their OK)

1. **Cloudflare Zero Trust:**
   - create the team (free plan) and add Google as the sign-in method;
   - create an Access application for the console's hostname;
   - add a policy allowing the owner's and staff emails;
   - put the team domain and audience tag in the API's vars.
2. **Deploy the console worker** with the `OWNER_API` service binding to the production API (and, if wanted, a second
   one for the hackathon stack).
3. **Domain** (already on the list):
   - host `/i/<token>` and `assetlinks.json`;
   - set the app's signing-key fingerprint in `assetlinks.json`.
4. **Email:** an account with Resend (or Postmark), with domain SPF/DKIM set up and `EMAIL_API_KEY` as a Worker secret.
5. **Play Console and RevenueCat:** a base plan or offer for the $39 plan with no free trial, and a RevenueCat offering
   with id `daycare` that uses it.
6. **Set `OWNER_EMAILS`.**
7. **Run migration 0009** on each D1 (hackathon and production) before deploying the code that needs it.

## 11. Left to the builder

- page layout, navigation order and chart style in the console;
- the exact wording of console labels (plain English) and of the two emails;
- the internal shape of the owner API routes and the order of work, provided the foundation (migration, `OwnerApi`,
  Access check, roles, audit) comes first;
- the JWT and JWKS code (WebCrypto, no new heavy dependency);
- where the `/i/<token>` page and `assetlinks.json` are served from;
- the Install Referrer plugin's native code;
- pagination sizes and refresh intervals not given above.

## 12. Settled after the builder check

**The owner decided:**
- **Spending cap:** monthly on production, resetting on the 1st, with an 80% warning (6.6).
- **Recording cleanup:** report only. The owner reviews and presses Delete; nothing is deleted automatically (6.7).
- **Teacher invites:** keep codes for now (7.2).

**Calls made by the designer (open to change):**
- the safety net asks the parent before linking (7.2);
- what Retry and Retire do (6.5);
- comps count for calls and the roster, never as paying (6.4);
- no demo families on the hackathon stack (7.1);
- the hackathon stack keeps a lifetime cap (6.6).

**Domain:** not decided yet.
- The invite host, `assetlinks.json` host, email sender and support address come from config (`APP_LINK_HOST`,
  `EMAIL_FROM`, `SUPPORT_EMAIL`).
- The App Links host is also baked into the Android manifest at build time from the same value.
- The full link-opens-the-app path can only be tested end to end once the domain exists. Until then, tests cover each
  piece and the Install Referrer path.
