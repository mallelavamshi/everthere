# EverThere Production Launch (2.0) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the hackathon EverThere app into a paid, US-only Google Play product. 2.0 adds:
- nanny logins made by the parent;
- video and own-voice avatars;
- the About Mia / Mia & me forms;
- parent rules;
- a family subscription through RevenueCat;
- push notifications;
- a separate production stack.

**Architecture:** The existing Hono-on-Workers API (`apps/api`), Capacitor app (`apps/mobile`) and shared package (`packages/shared`) are extended in place. New behaviour lives in focused services and routes, following the existing patterns:
- services: `services/*.ts`, routes: `routes/*.ts`;
- injectable remote clients via `createApp` options;
- Vitest in the Workers pool with `seedRows`/`authAs`.

A wrangler `production` environment deploys the same code to a new Worker, D1 and R2. The hackathon stack keeps running untouched.

**Tech Stack:**
- API: TypeScript, Hono, Cloudflare Workers, D1 and R2 (multipart uploads).
- Auth and Napster: Clerk Backend API; Napster `/public/digital-twins`.
- Billing and push: RevenueCat (`@revenuecat/purchases-capacitor`), Firebase Cloud Messaging HTTP v1, `@capacitor/push-notifications`.
- App: React 19, React Router 6, TanStack Query.
- Tests: Vitest.

**Spec:** `docs/superpowers/specs/2026-12-13-production-launch-design.md`. Read it alongside this plan; section numbers below (§) refer to it.

## Global Constraints

**Copy and product rules**
- No tech words on app screens. Never "NV1/NV2", "digital twin", "guardrails", "RevenueCat", "Clerk", "webhook" (memory rule `consumer-app-no-tech-ui`). Say "Rules", "video", "photo".
- Platform rules are visible to parents when opened, and never editable. Parent rules only add; they never remove platform rules.
- The Play app is US only. There is no public demo in the production build. The hackathon stack keeps its demo.

**Limits and money**
- Limits:
  - 2 parents per family;
  - 1 avatar per parent;
  - 3 nannies per family;
  - 3 avatar redos per calendar month;
  - 3 free test calls per avatar, each capped at 2 minutes and never counted against minutes.
- Plans:
  - `everthere_family` monthly at $24.99, yearly at $199.99;
  - **150 minutes per monthly window on both plans**, windows counted by our server from the subscription start;
  - 7-day trial with 30 minutes total;
  - `minutes_60` pack at $7.99. Pack minutes are used after the monthly 150, and don't expire while subscribed.
- Billing rules:
  - Calls started by a daycare teacher or a shared tablet never need the family's subscription and never use its minutes.
  - A running call is never cut off because minutes ran out. Only the max-call-length rule ends calls: a goodbye at limit − 60 s, a server end at limit + 60 s.
  - RevenueCat app user ID = family ID; entitlement id `family`.

**Data rules**
- Avatar video: MP4 (H.264 + AAC), 720p, at least 100 s and at most 180 s. Voice recording: at least 60 s, at most 10 MB. Uploads go to R2 in parts of at most 10 MB.
- Raw video, selfie and voice files are deleted 7 days after approval, and immediately when the avatar is deleted.
- Child info limits:
  - chip lists: loves, people and words 12 × 40–60 characters; comfort things 8 × 60; never-talk-about 12 × 40;
  - hard things: 300 characters;
  - memories: up to 30 × 300;
  - stories: up to 5, title 60 + body 3000.
- Per-call context budget: 6,000 characters.
- Rule defaults: max call 10 min (choices 5/10/15); calls per day 3 (choices 1–5 or none); quiet hours off; notify on start on; nanny transcripts off.

**Repo rules**
- Never print or commit secrets. Keys live only in `.env` and Worker secrets.
- Don't delete Cloudflare, Napster, Clerk, D1 or R2 resources or data without the user's explicit OK. Creating new production resources also needs the user's OK first.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Commit only when the user has approved committing for this work.
- `apps/api/test/schema-sync.test.ts` requires `apps/api/src/db/schema.ts` to match the migrations exactly, column order included.

## Review Focus

1. **Quiet hours that cross midnight** (20:00–07:00), checked in the child's time zone, including the DST change day. 06:59 must refuse and 07:00 must allow. *Pinned in Task 10.*
2. **A nanny removed, or her password reset, while she's signed in.** Her next API call must fail, not keep working until a token expires. *Pinned in Task 5.*
3. **RevenueCat events arriving twice or out of order** (a renewal before the initial purchase, the same pack purchase twice). State must end up correct, and minutes must never be double-credited. *Pinned in Task 16.*
4. **Video upload cut off midway** (app sent to the background, network drop). Retrying a part must work, and abandoned uploads must be cleaned up, never left half-made as an avatar. *Pinned in Task 13.*
5. **Usernames typed with different case or spaces** ("Jess.Rivera ", "jess.rivera"). They're the same login: unique case-insensitively, trimmed on sign-in. *Pinned in Task 5.*

---

## Phase 0: Gates (do first; stop and report to the user if either fails)

### Task 1: Napster twin probe

**Files:**
- Create: `scripts/napster/probeTwin.ts`
- Modify: `apps/api/src/napster/client.ts` (add `createDigitalTwin`, `listEthnicities`)
- Test: `apps/api/test/napster.test.ts`

**Interfaces:**
- Produces:
  - `createDigitalTwin(b: { firstName: string; lastName: string; description: string; gender: 'male'|'female'|'nonBinary'; ethnicity: string; externalClientId: string; pictureUrl?: string; videoUrl?: string; voiceUrl?: string; version: 'v1'|'v2'; tags?: Record<string,string> }): Promise<{ id: string }>`, which POSTs `/digital-twins`;
  - `listEthnicities(): Promise<string[]>`, which GETs `/companions/ethnicities` and normalizes whatever list shape comes back.

- [ ] **Step 1: Write the failing tests.**
  - `createDigitalTwin posts to /digital-twins with version v2` asserts the method, the path and that the body contains `videoUrl` and `version:'v2'`. It uses the fake `fetch` pattern already in `napster.test.ts`.
  - `createDigitalTwin surfaces CompanionV2NotEnabled as NapsterError code`.
- [ ] **Step 2: Run them.** Command: `pnpm --filter api test -- napster`. Expected: FAIL, because `createDigitalTwin` isn't a function.
- [ ] **Step 3: Implement both methods** in `napster/client.ts`, next to `createCompanion`.
- [ ] **Step 4: Run them.** Same command. Expected: PASS.
- [ ] **Step 5: Write `scripts/napster/probeTwin.ts`.**
  - It reads `NAPSTER_API_KEY` from `.env` and never prints it.
  - It calls `listEthnicities`, then `POST /digital-twins` with `version:'v2'`, a `pictureUrl` of the user's choosing and `externalClientId:'probe'`.
  - It prints only the status or error code: `CompanionV2NotEnabled`, `DigitalTwinConsentRequired` or ok plus an id.
- [ ] **Step 6: Ask the user before running the probe.** It creates a real Napster companion. Run it only with their OK, then report the result.
  - **If it fails** with `CompanionV2NotEnabled` or `DigitalTwinConsentRequired`: **stop the plan** and tell the user what to switch on.
  - **If it succeeds:** ask whether to delete the probe companion.
- [ ] **Step 7: Commit** `feat(napster): digital twin client methods and probe script`.

### Task 2: MP4 recording spike (throwaway)

**Files:**
- Create: `apps/mobile/src/features/dev/RecorderSpike.tsx`, a dev-only route mounted where the other `features/dev` previews are mounted.

- [ ] **Step 1: Build the spike screen.**
  - It opens the front camera at 1280×720 with `getUserMedia`.
  - It picks the first supported type from `['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4']` with `MediaRecorder.isTypeSupported`.
  - It records 100 s and shows: the chosen MIME type, the blob size, the duration, and whether `<video>` plays it back.
- [ ] **Step 2: Build a debug APK and run it on the user's phone.** Use `pnpm --filter mobile build && npx cap sync android`, then install with the existing Gradle debug flow. Note the MIME type and the size.
- [ ] **Step 3: Check that Napster accepts the file.**
  - Upload the recorded file to the hackathon R2 under `spike/` (with the user's OK).
  - Run the Task 1 probe with `videoUrl` set to the signed URL.
  - The result passes if Napster doesn't return `VideoUnsupportedFormat` or `VideoMissingAudio`.
- [ ] **Step 4: Report to the user.**
  - **MP4 works and Napster accepts it:** Task 15 builds the recorder in the web layer.
  - **It doesn't work:** stop and ask the user to approve the native CameraX fallback (§7.2) before Task 15.
  - Either way, delete the spike screen afterwards. No commit.

---

## Phase 1: Production stack

### Task 3: Production environment and the demo switch

**Files:**
- Modify:
  - `apps/api/wrangler.toml`: add `[env.production]` with its own `name = "everthere-api-prod"`, `d1_databases` (`everthere-prod`), `r2_buckets` (`everthere-media-prod`), `vars`, crons and the AI binding;
  - `apps/api/src/env.ts`: add `APP_ORIGINS?: string`, `DEMO_ENABLED?: string`, `AVATAR_NEEDS_TRIAL?: string`, `REVENUECAT_WEBHOOK_AUTH: string`, `FCM_SERVICE_ACCOUNT: string`;
  - `apps/api/src/index.ts`: CORS origins come from `env.APP_ORIGINS`, comma-separated, falling back to today's `APP_ORIGINS` constant. Hono's `cors({origin})` accepts a function `(origin, c) => ...`; read `c.env` there;
  - `apps/api/src/routes/demo.ts`: `/demo/sign-in` answers 404 unless `env.DEMO_ENABLED !== '0'`;
  - `apps/mobile/src/features/onboarding/Welcome.tsx`: render "Try the demo" only when `import.meta.env.VITE_DEMO_ENABLED !== '0'`;
  - `apps/mobile/src/vite-env.d.ts`.
- Test: `apps/api/test/demo.test.ts`, `apps/api/test/cors.test.ts`, `apps/mobile/test/gate.test.tsx` (or the Welcome test that exists).

**Interfaces:**
- Produces: env flags `DEMO_ENABLED` and `AVATAR_NEEDS_TRIAL` (string `'1'`/`'0'`), plus `APP_ORIGINS`. These are used by Tasks 14 and 21.

- [ ] **Step 1: Write the failing tests.**
  - `demo sign-in is 404 when DEMO_ENABLED is '0'`.
  - `CORS allows an origin listed in env.APP_ORIGINS and rejects one not listed`.
  - In the mobile test: `Welcome hides Try the demo when VITE_DEMO_ENABLED is '0'`.
- [ ] **Step 2: Run them.** Commands: `pnpm --filter api test -- demo cors` and `pnpm --filter mobile test -- Welcome`. Expected: FAIL.
- [ ] **Step 3: Implement the flags.** The hackathon `[vars]` keep the demo on: leave `DEMO_ENABLED` unset there. The production vars set `DEMO_ENABLED = "0"`, plus `APP_ORIGINS` and `CLERK_AUTHORIZED_PARTIES` (Capacitor origins and the user's domain) and the production `PUBLIC_API_BASE`.
- [ ] **Step 4: Run them.** Expected: PASS. Then run the whole suite with `pnpm --filter api test`. Expected: all pass.
- [ ] **Step 5: Ask the user before creating resources.** With their OK, run `npx wrangler d1 create everthere-prod` and `npx wrangler r2 bucket create everthere-media-prod`, then paste the new database id into `[env.production]`. Production secrets are set by the user, or with their OK, using `wrangler secret put … --env production`. Never echo the values.
- [ ] **Step 6: Commit** `chore(api): production wrangler environment, origin and demo switches`.

---

## Phase 2: Data model

### Task 4: Migration 0007 and the schema

**Files:**
- Create: `apps/api/migrations/0007_production.sql`
- Modify: `apps/api/src/db/schema.ts`, `packages/shared/src/domain.ts` (add `'reported'` to `FLAG_CATEGORIES`)
- Test: `apps/api/test/schema-sync.test.ts` (exists), plus `apps/api/test/migration0007.test.ts`

**Interfaces:**
- Produces the tables and columns in spec §8 with these exact names. Lists are JSON text and default to `'[]'`. Booleans are integer 0/1. Times are epoch ms.
  - `nanny_login(user_id PK, family_id, username, username_lc UNIQUE, password_hash, created_by, created_at, password_changed_at)`
  - `child_profile(child_id PK, loves, people, comfort_things, words, never_topics, hard_things TEXT, updated_at)`
  - `child_memory(id PK, child_id, text, created_by, created_at)`, indexed on child_id
  - `child_story(id PK, child_id, title, body, created_by, created_at)`, indexed on child_id
  - `child_rules(child_id PK, max_call_min DEFAULT 10, calls_per_day DEFAULT 3 (NULL = no limit), quiet_start TEXT NULL 'HH:MM', quiet_end TEXT NULL, notify_on_start DEFAULT 1)`
  - `avatar` new columns: `kind TEXT NOT NULL DEFAULT 'photo_stock'` ('photo_stock'|'photo_voice'|'video'), `source_video_key`, `source_voice_key`, `raw_delete_after INTEGER`, `gender`, `ethnicity`
  - `family_subscription(family_id PK, status, is_trial, sub_started_at, period_end, product_id, updated_at)`. Status is one of 'active'|'trial'|'grace'|'cancelled'|'expired'.
  - `minute_pack(id PK, family_id, minutes, purchased_at, store_txn_id UNIQUE)`
  - `usage_entry(session_id PK, family_id, seconds, window_start, created_at)`, indexed on (family_id, window_start)
  - `push_token(token PK, user_id, platform, updated_at)`
  - `revenuecat_event(event_id PK, received_at)`
  - `upload(id PK, user_id, key, r2_upload_id, purpose, created_at, completed_at)` (used by Task 13)
  - `alert.kind` enum gains `'usage'` (used by Task 16). It's an enum in `schema.ts`; check whether the migration has a CHECK constraint to change too.
  - `user.parent_consent_at INTEGER`
  - `comfort_session.max_call_ms INTEGER` (the rule frozen at call start)
- The data copy, in the same migration: for every child with plans, insert a `child_profile` row. `loves` = the distinct union of `comfort_plan.favorites`; `never_topics` = the distinct union of `comfort_plan.never_topics`, both built with `json_each` + `json_group_array(DISTINCT value)`. Old columns stay and are never dropped.

- [ ] **Step 1: Write the failing test** `migration0007.test.ts`.
  - It seeds two `comfort_plan` rows for one child, with favorites `["Bluey","dinos"]` and `["dinos","mango"]`.
  - It runs the migration's data-copy statement and asserts that `child_profile.loves` parses to the set `{"Bluey","dinos","mango"}`.
  - Follow how `test/apply-migrations.ts` runs migrations. If migrations run before seeding, run the copy statement exported as a string constant from `src/db/backfill.ts`, and use the same string inside the SQL file.
- [ ] **Step 2: Run it.** Command: `pnpm --filter api test -- migration0007 schema-sync`. Expected: FAIL.
- [ ] **Step 3: Write `0007_production.sql`** and the matching `schema.ts` tables, in the same column order.
- [ ] **Step 4: Run it.** Expected: PASS. Then run the full suite: all pass.
- [ ] **Step 5: Commit** `feat(db): 0007 production tables and comfort plan backfill`.

---

## Phase 3: Accounts

### Task 5: Nanny logins (API)

**Files:**
- Create:
  - `apps/api/src/lib/password.ts`: `hashPassword(pw: string): Promise<string>` and `verifyPassword(pw: string, stored: string): Promise<boolean>`. Same `pbkdf2$iter$salt$hash` format as `auth/acting.ts`; extract the shared `derive` there and reuse it.
  - `apps/api/src/auth/clerkAdmin.ts`: an injectable `ClerkAdmin = { createUser(b: { username: string; firstName: string; lastName?: string }): Promise<{ id: string }>; revokeSessions(userId: string): Promise<void>; deleteUser(userId: string): Promise<void> }`. `createUser` calls `POST https://api.clerk.com/v1/users` with `username` and `skip_password_requirement: true`. `revokeSessions` lists `GET /v1/sessions?user_id=…&status=active` and revokes each one.
  - `apps/api/src/services/nannies.ts`
  - `apps/api/src/routes/nannies.ts`
- Modify:
  - `apps/api/src/index.ts`: add `clerkAdmin?: ClerkAdmin` to `CreateAppOptions`, and mount the routes;
  - `apps/api/src/auth/clerk.ts`: add `/api/nanny/sign-in` to `PUBLIC_PATHS`;
  - `packages/shared/src/schemas.ts`: add `NannyCreateBody { name: 1–60, username: /^[a-z0-9.]{4,20}$/ after trim+lowercase, password: 8–128, childIds: 1–20 }`, `NannySignInBody { username, password }`, `NannyPasswordBody { password }`;
  - `apps/api/src/routes/invites.ts`: refuse a `co_parent` redeem when the family already has 2 parents (`INVITE_INVALID`, "This family already has two parents").
- Test: `apps/api/test/nannies.test.ts`, `apps/api/test/invites.test.ts`

**Interfaces:**
- Consumes: `clerkSignInToken(env, userId)` from `auth/demo.ts`, `hitRateLimit` from `services/demo.ts`, and `requireParentOf` from `auth/access.ts`.
- Produces these routes:

  | Route | Body | Response |
  |---|---|---|
  | `POST /api/families/:familyId/nannies` | `NannyCreateBody` | `{ userId, username, name }` |
  | `GET /api/families/:familyId/nannies` | | `{ nannies: { userId, name, username, childIds: string[] }[] }` |
  | `POST /api/nannies/:userId/password` | `NannyPasswordBody` | `{ ok: true }` |
  | `PUT /api/nannies/:userId/children` | `{ childIds }` | `{ ok: true }` |
  | `DELETE /api/nannies/:userId` | | `{ ok: true }` |
  | `POST /api/nanny/sign-in` (public) | `NannySignInBody` | `{ ticket }` |

- [ ] **Step 1: Write the failing tests** in `nannies.test.ts`, with a fake `ClerkAdmin` and a fake `signInToken`:
  - `parent creates a nanny: user row, nanny_login row, home connections for each child`;
  - `a 4th nanny in one family is refused (INVALID, "up to 3 nannies")`;
  - `username is unique case-insensitively: creating "Jess.Rivera" after "jess.rivera" is refused`;
  - `sign-in trims and lowercases the username and returns a ticket for the right password`;
  - `wrong password returns UNAUTHENTICATED; the 6th try within 10 minutes for the same username returns RATE_LIMITED`;
  - `password reset calls clerkAdmin.revokeSessions(nannyUserId) and the old password no longer signs in`;
  - `removing a nanny deletes her connections and nanny_login, calls revokeSessions, and her next GET /api/caregiver/children returns []`;
  - `a nanny cannot call POST /api/families/:id/nannies, PUT plans, POST /api/avatars (FORBIDDEN or NOT_FOUND)`;
  - `a parent of another family cannot list or remove this family's nannies (NOT_FOUND)`.

  In `invites.test.ts`: `co_parent redeem is refused when the family already has 2 parents`.
- [ ] **Step 2: Run them.** Command: `pnpm --filter api test -- nannies invites`. Expected: FAIL.
- [ ] **Step 3: Implement it.**
  - **Creating a nanny:** create the Clerk user first. Then, in one D1 batch, insert the `user` row (`name`, `email = ''`), the `nanny_login` row and the `connection` rows (`kind='home'`, `caregiver_user_id`). If the batch fails, call `clerkAdmin.deleteUser`.
  - **Rate limits:** sign-in uses keys `nanny-signin:u:<username_lc>` and `nanny-signin:ip:<CF-Connecting-IP>`, 5 per 10 minutes each.
- [ ] **Step 4: Run them.** Expected: PASS. Then run the full suite: all pass.
- [ ] **Step 5: Commit** `feat(api): parent-made nanny logins with ticket sign-in`.

### Task 6: Nanny logins (app)

**Files:**
- Create:
  - `apps/mobile/src/features/caregivers/AddNannySheet.tsx`
  - `apps/mobile/src/features/caregivers/NannyCredentialsCard.tsx`
  - `apps/mobile/src/features/caregivers/nannyApi.ts`
  - `apps/mobile/src/features/onboarding/NannySignIn.tsx`
- Modify:
  - `apps/mobile/src/features/caregivers/CaregiversTab.tsx`: a "Nannies" list with Add, Reset password and Remove; the existing invite becomes a secondary "Nanny has her own email?" link;
  - `apps/mobile/src/features/onboarding/SignIn.tsx`: add an "I'm a nanny" link;
  - `OnboardingRoutes.tsx`: add a `nanny` route;
  - `apps/mobile/src/features/caregivers/InviteSheet.tsx`: the co-parent wording becomes "Invite {child}'s other parent".
- Test: `apps/mobile/test/nanny.test.tsx`

**Interfaces:**
- Consumes: the Task 5 routes, plus `authOps.ticketSignIn(ticket)` from `features/onboarding/authOps.ts`.
- Produces: `nannyApi.create/list/resetPassword/setChildren/remove/signIn`.

- [ ] **Step 1: Write the failing tests.**
  - `AddNannySheet suggests a username from the name ("Jess Rivera" → "jess.rivera") and a generated password of at least 10 characters`.
  - `after save, the credentials card shows username and password once, with Copy and Share`.
  - `NannySignIn calls nannyApi.signIn then authOps.ticketSignIn with the returned ticket`.
  - `wrong password shows "That username or password isn't right"`.
- [ ] **Step 2: Run them.** Command: `pnpm --filter mobile test -- nanny`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Use the existing `ui/` components and the `shareCode.ts` pattern for Share. After sign-in, the existing role detection in `lib/role.ts` routes a user with only home connections to the caregiver roster. Check that it does, and fix it if not.
- [ ] **Step 4: Run them.** Expected: PASS. Run `pnpm --filter mobile typecheck`: clean.
- [ ] **Step 5: Commit** `feat(mobile): add, reset and remove nanny logins; nanny sign-in`.

---

## Phase 4: Child information

### Task 7: Prompt building with the profile and the budget

**Files:**
- Modify: `packages/shared/src/prompt.ts`, `packages/shared/src/index.ts`
- Test: `packages/shared/test/prompt.test.ts`

**Interfaces:**
- Produces:
  - `PlanInput` gains `profile: ChildProfileInput`, where `ChildProfileInput = { loves: string[]; people: string[]; comfortThings: string[]; words: string[]; neverTopics: string[]; hardThings?: string; memories: string[] /* newest first */; storyTitles: string[] }`. `PlanInput.favorites` and `PlanInput.neverTopics` are removed; callers use `profile`.
  - `export const CONTEXT_BUDGET_CHARS = 6000`.
  - `buildSessionContext(plan, situation)` adds sections in this exact priority, dropping whole lower-priority sections, then trimming memories one by one, until the result is ≤ 6000 characters: situation → today note → never-talk-about → basics/tone/nicknames/phrases/song → loves, people, comfort things, words → hard things → memories (newest first) → story titles.
  - `buildStoryMessage(title: string, body: string): string` returns `Now tell the story "${title}" in your own warm words, slowly, as ${'{parentTitle}'} would. Here it is: ${body}`, with the parent title passed in as a third argument.
  - `export const PLATFORM_RULES: readonly { short: string; plain: string }[]`, the seven rules. `buildAgentInstructions` builds its RULES block from it, and the app's Always-on card shows `plain`.

- [ ] **Step 1: Write the failing tests.**
  - `context never exceeds 6000 chars with 30 memories of 300 chars and 5 story titles`.
  - `today note and never-talk-about survive when memories overflow`.
  - `memories are trimmed oldest-first`.
  - `hard things appear with the instruction to be gentle only if the child brings it up`.
  - `buildAgentInstructions contains every PLATFORM_RULES entry's text`.
  - `buildStoryMessage includes the title and body`.
- [ ] **Step 2: Run them.** Command: `pnpm --filter @everthere/shared test -- prompt`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Update the existing prompt tests for the moved `favorites`/`neverTopics`.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(shared): child profile in prompts, 6000-char budget, platform rules constant`.

### Task 8: Child profile, memories and stories (API)

**Files:**
- Create: `apps/api/src/services/profile.ts`, `apps/api/src/routes/profile.ts`
- Modify:
  - `packages/shared/src/schemas.ts`: add `ProfileBody`, `MemoryBody { text 1–300 }` and `StoryBody { title 1–60, body 1–3000 }`; `PlanBody` stops accepting `favorites` and `neverTopics`;
  - `apps/api/src/services/sessions.ts`: `loadSessionSetup` builds `plan.profile` from `child_profile`, the newest 30 `child_memory` rows and `child_story` titles;
  - `apps/api/src/routes/sessions.ts`: `GET /sessions/:id/context` adds `stories: { id, title, body }[]`;
  - `packages/shared/src/api.ts`: the `SessionContextView.stories` type.
- Test: `apps/api/test/profile.test.ts`, `apps/api/test/sessions.test.ts`

**Interfaces:**
- Produces:

  | Route | Body | Response / rule |
  |---|---|---|
  | `GET /api/children/:id/profile` | | `{ loves, people, comfortThings, words, neverTopics, hardThings, memories: {id,text,createdAt}[], stories: {id,title,body}[] }` |
  | `PUT /api/children/:id/profile` | `ProfileBody` (lists and hardThings only) | |
  | `POST /api/children/:id/memories` | `MemoryBody` | Refuses the 31st with INVALID |
  | `DELETE /api/children/:id/memories/:memoryId` | | |
  | `POST /api/children/:id/stories` | `StoryBody` | Refuses the 6th |
  | `PUT /api/children/:id/stories/:storyId` | | |
  | `DELETE /api/children/:id/stories/:storyId` | | |

  Every route requires `requireParentOf`. Nannies get NOT_FOUND.

- [ ] **Step 1: Write the failing tests.**
  - `either parent can edit the profile; the other parent sees the change`.
  - `nanny gets NOT_FOUND on GET and PUT profile`.
  - `31st memory refused; 6th story refused`.
  - `session context includes stories and the profile's loves; it no longer reads comfort_plan.favorites`.
- [ ] **Step 2: Run them.** Command: `pnpm --filter api test -- profile sessions`. Expected: FAIL.
- [ ] **Step 3: Implement it.**
- [ ] **Step 4: Run them.** Expected: PASS. Run the full suite: all pass.
- [ ] **Step 5: Commit** `feat(api): shared child profile, memories and stories`.

### Task 9: About Mia form, Mia & me, Story button (app)

**Files:**
- Create:
  - `apps/mobile/src/features/plan/AboutChild.tsx`: the form in §7.3, with a hint and an example under every field. The copy comes from `features/plan/aboutCopy.ts`;
  - `apps/mobile/src/features/plan/MemoriesEditor.tsx`, `StoriesEditor.tsx`, `profileApi.ts`;
  - `apps/mobile/src/features/plan/readiness.ts`: `readiness(profile, plan): { percent: number; canCall: boolean }`.
- Modify:
  - `apps/mobile/src/features/plan/ComfortPlan.tsx`: becomes "{child} & me", without the favourites and never-topics chips;
  - `apps/mobile/src/features/parent/ParentRoutes.tsx`: add the route `children/:childId/about`;
  - `apps/mobile/src/live/LiveSession.tsx` and `useNapsterSession.ts`: a 📖 Story button next to 🎵 Song. It opens a picker of `context.stories` and sends `buildStoryMessage(...)` with the same `send_message` system path the song uses.
- Test: `apps/mobile/test/aboutChild.test.tsx`, `apps/mobile/test/readiness.test.ts`, `apps/mobile/test/liveSession.test.tsx`

**Interfaces:**
- Consumes: the Task 8 routes, plus `buildStoryMessage` from Task 7.
- Produces: `readiness()`. `canCall` is true exactly when the child has a name, the plan has a `parentTitle`, and `profile.loves.length >= 3`. `percent` is the share of these 9 sections that are non-empty: loves, people, comfort things, words, hard things, memories, stories, nicknames, phrases. It's rounded to a multiple of 10.

- [ ] **Step 1: Write the failing tests.**
  - `readiness is canCall=false with 2 loves and true with 3`.
  - `percent rounds to tens`.
  - `AboutChild shows each field's hint and example text`.
  - `Story button lists story titles and sends a system message containing the chosen story's body`.
  - `Story button is hidden when there are no stories`.
- [ ] **Step 2: Run them.** Command: `pnpm --filter mobile test -- aboutChild readiness liveSession`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Show the readiness meter at the top of About Mia as "{Title}'s avatar knows {child}: {percent}%". If `canCall` is false, list what's missing.
- [ ] **Step 4: Run them.** Expected: PASS. Typecheck is clean.
- [ ] **Step 5: Commit** `feat(mobile): About child form, child & me plan, Story button`.

---

## Phase 5: Rules and reporting

### Task 10: Parent rules and reporting (API)

**Files:**
- Create: `apps/api/src/services/rules.ts`, `apps/api/src/routes/rules.ts`
- Modify:
  - `apps/api/src/routes/sessions.ts` (POST `/sessions`):
    - after the access check, for **non-daycare calls only** (no acting org and no `daycareOrgOf`), call `assertRulesAllow(env, childId, now)`;
    - store `max_call_ms` on the session;
    - return `{ sessionId, token, maxCallMs }`;
  - `apps/api/src/cron.ts` `capOverdue`: end a session at `started_at + COALESCE(max_call_ms, LIMITS.sessionMaxMs) + 60_000`;
  - `packages/shared/src/api.ts`: add error codes `QUIET_HOURS`, `DAILY_LIMIT`, `NO_SUBSCRIPTION`, `OUT_OF_MINUTES`;
  - `apps/api/src/routes/sessions.ts`: add `POST /sessions/:id/report`.
- Test: `apps/api/test/rules.test.ts`, `apps/api/test/sessions.test.ts`, `apps/api/test/cron.test.ts`

**Interfaces:**
- Produces:
  - `GET /api/children/:id/rules` returns `{ maxCallMin: 5|10|15, callsPerDay: 1|2|3|4|5|null, quietStart: 'HH:MM'|null, quietEnd: 'HH:MM'|null, notifyOnStart: boolean }`, with defaults when there's no row.
  - `PUT` the same, parents only.
  - `assertRulesAllow(env, childId: string, now: number): Promise<{ maxCallMs: number }>`. It throws `QUIET_HOURS` ("It's quiet hours for {child} right now.") or `DAILY_LIMIT` ("{child} has had {n} calls today. That's the limit her parents set."). Days and quiet hours use `child.timezone`. Use the existing `lib/orgTime.ts` helpers if they fit, otherwise `Intl.DateTimeFormat` with `timeZone`.
  - `POST /api/sessions/:id/report` with `{ quote: 1–1000, note?: ≤500 }` inserts `session_flag(source='manual', category='reported', severity='low')`. Only parents of the session's child may call it.

- [ ] **Step 1: Write the failing tests.**
  - `quiet hours 20:00–07:00 in America/New_York: 06:59 local refused, 07:00 allowed, 23:30 refused` (Review Focus 1).
  - `quiet hours across the March DST change still compare local wall time` (Review Focus 1).
  - `calls_per_day 3: the 4th parent/nanny call that local day is refused; a call started by a daycare teacher is not counted against or blocked by family rules`.
  - `POST /sessions returns maxCallMs = 600000 by default and 300000 when the rule is 5`.
  - `capOverdue ends a session 60s after its max_call_ms, not before`.
  - `report creates a reported flag; a nanny gets NOT_FOUND`.
- [ ] **Step 2: Run them.** Command: `pnpm --filter api test -- rules sessions cron`. Expected: FAIL.
- [ ] **Step 3: Implement it.**
- [ ] **Step 4: Run them.** Expected: PASS. Run the full suite: all pass.
- [ ] **Step 5: Commit** `feat(api): parent rules, per-call length, reply reporting`.

### Task 11: Rules screen, goodbye timing, Report button (app)

**Files:**
- Create: `apps/mobile/src/features/plan/RulesScreen.tsx`, `rulesApi.ts`
- Modify:
  - `apps/mobile/src/features/plan/LockedRules.tsx`: render all of `PLATFORM_RULES[].plain`, read-only. Drop the local `LOCKED_RULES` array. Add "Anything worrying is flagged to you after each call";
  - `apps/mobile/src/live/useNapsterSession.ts`: use `maxCallMs` from the start response. At `maxCallMs − 60_000`, send a system message: "It's almost time to say goodbye. Help {child} say a warm goodbye now." Keep `warnMs` for the on-screen warning;
  - `apps/mobile/src/features/sessions/Transcript.tsx`: add "Report this reply" on avatar lines, opening a sheet with an optional note;
  - `ParentRoutes.tsx`: add the route `children/:childId/rules`;
  - the caregiver call-start error handling: friendly copy for `QUIET_HOURS` and `DAILY_LIMIT`.
- Test: `apps/mobile/test/rules.test.tsx`, `apps/mobile/test/liveSession.test.tsx`

- [ ] **Step 1: Write the failing tests.**
  - `Always on card lists 7 rules and has no inputs or buttons`.
  - `each parent rule shows its one-sentence explanation`.
  - `goodbye system message is sent at maxCallMs - 60s`.
  - `Report this reply posts the line's text`.
- [ ] **Step 2: Run them.** Command: `pnpm --filter mobile test -- rules liveSession`. Expected: FAIL.
- [ ] **Step 3: Implement it.** These are the one-sentence explanations:

  | Rule | Explanation |
  |---|---|
  | Max call length | "Calls end gently after {n} minutes with a goodbye." |
  | Calls per day | "After {n} calls in a day, the Call button rests until tomorrow." |
  | Quiet hours | "No calls between {start} and {end}." |
  | Tell me | "You'll get a notification when a call starts." |
  | Nanny can read transcripts | "Your nanny can read what was said in each call." |
- [ ] **Step 4: Run them.** Expected: PASS. Typecheck is clean.
- [ ] **Step 5: Commit** `feat(mobile): rules screen, always-on card, goodbye timing, report a reply`.

---

## Phase 6: Avatars

### Task 12: Napster companion webhook

**Files:**
- Modify: `apps/api/src/routes/webhooks.ts`. Handle companion events: the event types Napster sends when a companion is updated. Confirm the names from the Napster webhooks doc page (`/docs/monitoring-your-omniagent/webhooks`) and put them in a constant. On such an event, load the avatar by `napster_companion_id` and call `advanceAvatar`.
- Test: `apps/api/test/webhook.test.ts`

- [ ] **Step 1: Write the failing test.** `companion updated webhook advances a creating avatar to ready when Napster reports readyToUse`, using the existing HMAC test helper.
- [ ] **Step 2: Run it.** Command: `pnpm --filter api test -- webhook`. Expected: FAIL.
- [ ] **Step 3: Implement it.** The polling in `advanceCreating` (cron) stays as the fallback.
- [ ] **Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): advance avatars on Napster companion webhooks`.

### Task 13: Uploads in parts (API)

**Files:**
- Create: `apps/api/src/routes/uploads.ts`, `apps/api/src/services/uploads.ts`
- Modify: `apps/api/src/lib/mediaKeys.ts` (new purposes `avatar-video` and `avatar-voice`, owned-key check), `apps/api/src/cron.ts` (abort uploads older than 24 h). The `upload` table comes from Task 4.
- Test: `apps/api/test/uploads.test.ts`

**Interfaces:**
- Produces:

  | Route | Body / params | Response / rule |
  |---|---|---|
  | `POST /api/uploads` | `{ purpose: 'avatar-video'|'avatar-voice', contentType: 'video/mp4'|'audio/mp4'|'audio/webm'|'audio/mpeg'|'audio/wav' }` | `{ uploadId, key }` |
  | `PUT /api/uploads/:uploadId/parts/:n` | raw body, ≤ 10 MB, n is 1–30 | `{ etag }`. Re-sending the same n replaces that part. |
  | `POST /api/uploads/:uploadId/complete` | `{ parts: { n, etag }[] }` | `{ key, size }`. Refuses a voice upload over 10 MB and a video over 200 MB, and aborts it. |

  All routes are owner-only, using R2 `createMultipartUpload` / `resumeMultipartUpload`.

- [ ] **Step 1: Write the failing tests.**
  - `three parts upload and complete into one object`.
  - `re-sending part 2 replaces it and complete still succeeds` (Review Focus 4).
  - `another user cannot PUT a part (NOT_FOUND)`.
  - `voice over 10 MB is refused at complete`.
  - `cron aborts an incomplete upload older than 24h and deletes its row` (Review Focus 4).
- [ ] **Step 2: Run them.** Command: `pnpm --filter api test -- uploads`. Expected: FAIL.
- [ ] **Step 3: Implement it.**
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): multipart uploads for avatar video and voice`.

### Task 14: Avatar creation, three kinds (API)

**Files:**
- Modify:
  - `packages/shared/src/schemas.ts`: `AvatarCreateBody` becomes a discriminated union on `kind`:
    - `'photo_stock'`: `{ photoKey, voiceId, consentName, parentTitle }` (today's shape);
    - `'photo_voice'`: `{ photoKey, voiceKey, gender, ethnicity, consentName, parentTitle }`;
    - `'video'`: `{ videoKey, gender, ethnicity, consentName, parentTitle }`;
  - `apps/api/src/routes/avatars.ts`:
    - creation per kind (§7.2 table), using `createDigitalTwin` from Task 1;
    - `externalClientId` = `await childClientId(...)`-style derived id of the avatar id;
    - `lastName` comes from the user's name;
    - `description` is the existing `companionDescription`;
    - a twin's voice is stored as `customVoice(companionId)` so the existing `custom:` path applies;
  - `apps/api/src/services/avatars.ts`:
    - on approve, set `raw_delete_after = now + 7 days`;
    - when a redo is approved, delete the previous avatar's Napster agent and companion and its row;
  - `apps/api/src/cron.ts`: delete raw files when `raw_delete_after` has passed, then null the keys;
  - `GET /api/avatars/ethnicities` proxies `listEthnicities`, cached for a day.
- Test: `apps/api/test/avatars.test.ts`, `apps/api/test/cron.test.ts`

**Interfaces:**
- Consumes: `createDigitalTwin` and `listEthnicities` (Task 1), and the upload keys (Task 13).
- Produces: `POST /api/avatars` accepts the union. The view adds `kind`.

- [ ] **Step 1: Write the failing tests.**
  - `video kind calls createDigitalTwin with version v2 and a signed videoUrl, no voiceUrl`.
  - `photo_voice kind calls createDigitalTwin with version v1, pictureUrl and voiceUrl`.
  - `photo_stock still calls createCompanion`.
  - `a 4th avatar creation in one calendar month is refused (INVALID, "You can redo your avatar 3 times a month")`.
  - `a second avatar replaces the first only after approval; the first's Napster agent and companion are deleted then`.
  - `when AVATAR_NEEDS_TRIAL is '1' and the family has no trial or subscription, creation returns NO_SUBSCRIPTION`.
  - `cron deletes source_video_key and photo object after raw_delete_after`.
  - `video key must be owned by the caller`.
- [ ] **Step 2: Run them.** Command: `pnpm --filter api test -- avatars cron`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Map Napster errors (`VideoTooShort`, `VideoMissingAudio`, `VideoUnsupportedFormat`, `ImageValidationNoFaceDetected`, `ImageValidationMultipleFaceDetected`, `VideoValidationFailed`) to `INVALID`, with plain retry messages. For example: "We couldn't see your face clearly. Try again near a window." and "We need at least 90 seconds of you talking."
- [ ] **Step 4: Run them.** Expected: PASS. Run the full suite: all pass.
- [ ] **Step 5: Commit** `feat(api): video and own-voice avatars via Napster twins`.

### Task 15: Avatar setup flow (app)

Requires the Task 2 result. If the native fallback was approved, replace `VideoRecorder.tsx` with the native plugin, keeping the same props.

**Files:**
- Create:
  - `apps/mobile/src/features/avatar/ChooseKind.tsx`: the two cards, with the copy in §7.2;
  - `VideoRecorder.tsx`: oval guide, a light hint, a teleprompter fed from `teleprompter.ts`, a progress ring, Stop disabled until 100 s, automatic stop at 180 s, playback, re-record and Send;
  - `VoiceRecorder.tsx`: a script, Stop disabled until 60 s;
  - `teleprompter.ts`: the consent line first, `Hi, I'm {fullName}. I agree to EverThere making my avatar and voice for my children.`, then about 2 minutes of prompts addressed to the child;
  - `uploadInParts.ts`: `uploadInParts(blob: Blob, purpose, contentType, onProgress): Promise<string /* key */>`. It uses 10 MB parts and retries a failed part up to 3 times.
- Modify:
  - `AvatarSetup.tsx`: the step order becomes title → ChooseKind → (video | photo → voice choice) → consent → creating;
  - `PhotoStep.tsx`: camera only, gallery removed;
  - `VoiceStep.tsx`: offer "Record my voice" or "Pick a voice";
  - `ConsentStep.tsx`: gender and ethnicity selects (from `GET /avatars/ethnicities`), with the line "This helps the avatar look like you". Shown only for the video and photo_voice kinds;
  - `Creating.tsx`: video copy "This can take a few hours. We'll send you a notification." and photo copy "This takes a few minutes."
- Test: `apps/mobile/test/avatar.test.tsx`

- [ ] **Step 1: Write the failing tests.**
  - `ChooseKind shows both cards; no screen text contains NV1, NV2 or "twin"`.
  - `VideoRecorder keeps Stop disabled before 100s and stops itself at 180s` (with fake timers and a mocked MediaRecorder).
  - `the teleprompter's first line is the consent line with the parent's full name`.
  - `uploadInParts retries a failed part and resolves with the key`.
  - `PhotoStep has no gallery option`.
- [ ] **Step 2: Run them.** Command: `pnpm --filter mobile test -- avatar`. Expected: FAIL.
- [ ] **Step 3: Implement it.**
- [ ] **Step 4: Run them.** Expected: PASS. Typecheck is clean.
- [ ] **Step 5: Try it on the phone.** Make one real photo_voice avatar on the hackathon stack, with the user's OK. Make one video avatar too, if Task 1 confirmed NV2.
- [ ] **Step 6: Commit** `feat(mobile): video and photo avatar setup with live recording`.

---

## Phase 7: Subscription and minutes

### Task 16: Billing, minutes and the RevenueCat webhook (API)

**Files:**
- Create:
  - `apps/api/src/services/billing.ts`
  - `apps/api/src/routes/billing.ts`
  - `apps/api/src/routes/revenuecat.ts`: `POST /api/webhooks/revenuecat`, added to `PUBLIC_PATHS`. It's authorized by `Authorization: Bearer ${env.REVENUECAT_WEBHOOK_AUTH}`, compared with `timingSafeEqualHex`.
- Modify:
  - `apps/api/src/routes/sessions.ts`: for non-daycare `kind='child'` calls, call `assertCanCall(env, familyId, now)` after `assertRulesAllow`. Look up `familyId` from `child.family_id`;
  - `apps/api/src/routes/avatars.ts` (`POST /avatars/:id/test-session`): test calls aren't gated by the subscription, but each avatar gets at most 3 (counted from `comfort_session` rows with `kind='test'`), each with `max_call_ms = 120000`. A 4th returns INVALID ("You've used the 3 test calls for this avatar");
  - `apps/api/src/services/finalize.ts`: when a non-daycare child session finalizes, `INSERT OR IGNORE INTO usage_entry (session_id, family_id, seconds, window_start, created_at)`;
  - `apps/api/src/services/erase.ts`: never deletes `usage_entry`. Verify this in Task 20.
- Test: `apps/api/test/billing.test.ts`, `apps/api/test/sessions.test.ts`

**Interfaces:**
- Produces:
  - `windowStart(subStartedAt: number, now: number): number`. It's the most recent monthly anniversary of `subStartedAt` at or before `now`, in UTC. A start on the 31st falls on the month's last day.
  - `allowance(env, familyId, now): Promise<{ status: 'none'|'trial'|'active'|'grace'|'cancelled'|'expired'; includedSeconds: number; packSeconds: number; usedSeconds: number; windowStart: number; windowEnd: number }>`. `includedSeconds` is 9000 when active or in grace, 1800 in trial, otherwise 0.
  - `assertCanCall(env, familyId, now): Promise<void>`. It throws `NO_SUBSCRIPTION` when the status is none or expired. It throws `OUT_OF_MINUTES` when used ≥ included + unused pack seconds. Pack seconds are used only after included seconds run out.
  - `GET /api/families/:id/usage` returns `allowance` plus `{ renewsAt }`. Parents only.
  - The webhook handles RevenueCat event types `INITIAL_PURCHASE`, `RENEWAL`, `CANCELLATION`, `UNCANCELLATION`, `EXPIRATION`, `BILLING_ISSUE`, `PRODUCT_CHANGE` and `NON_RENEWING_PURCHASE` (`product_id` `minutes_60` → `minute_pack` with `store_txn_id = transaction_id`, 3600 seconds). It's idempotent on `event.id` through `revenuecat_event`. Each event sets state from the event's own fields (`period_type`, `expiration_at_ms`, `purchased_at_ms`), so out-of-order delivery converges. `sub_started_at` is set only by `INITIAL_PURCHASE` (or by the first event seen, when that's missing). `app_user_id` = family ID.
  - **80% alert:** after inserting `usage_entry`, if usage crosses 80% of included seconds for the first time in the window, insert an `alert` (kind `usage`, added in Task 4) for each parent. Task 18 adds the push.

- [ ] **Step 1: Write the failing tests.**
  - `a 4th test call for one avatar is refused; test calls never write usage_entry`.
  - `windowStart: started Jan 31, now Mar 1 → Feb 28/29`.
  - `150 min per window on a yearly plan resets each month`.
  - `trial allows 30 minutes total`.
  - `NO_SUBSCRIPTION for a family without a subscription; a daycare teacher's call for that child still starts`.
  - `OUT_OF_MINUTES when used ≥ included; a pack adds 3600 seconds used only after included`.
  - `a running call is not ended when minutes run out (capOverdue ignores minutes)`.
  - `duplicate webhook event id is ignored`.
  - `RENEWAL before INITIAL_PURCHASE still ends active with the right period_end` (Review Focus 3).
  - `the same minutes_60 transaction_id twice credits once` (Review Focus 3).
  - `webhook without the right Authorization is 401`.
  - `usage_entry is written once per finalized family call and not for daycare calls`.
  - `80% alert fires once per window`.
- [ ] **Step 2: Run them.** Command: `pnpm --filter api test -- billing sessions`. Expected: FAIL.
- [ ] **Step 3: Implement it.**
- [ ] **Step 4: Run them.** Expected: PASS. Run the full suite: all pass.
- [ ] **Step 5: Commit** `feat(api): family subscription, monthly minutes, packs, RevenueCat webhook`.

### Task 17: Paywall, usage and purchases (app)

**Files:**
- Create:
  - `apps/mobile/src/features/billing/purchases.ts`: a thin wrapper over `@revenuecat/purchases-capacitor`. `configure(familyId)` uses `Purchases.configure({ apiKey: import.meta.env.VITE_REVENUECAT_ANDROID_KEY, appUserID: familyId })`. It also exposes `offerings()`, `buy(packageId)`, `buyMinutes()` and `restore()`. It's mockable in tests;
  - `Paywall.tsx`:
    - the copy: "EverThere Family. About 35 calls a month. Both parents, unlimited kids, up to 3 nannies.";
    - monthly and yearly options, and a "Start 7-day free trial" button;
    - the auto-renew text: "Renews automatically at $24.99/month (or $199.99/year) until you cancel in Google Play.";
    - links to Terms and Privacy;
  - `UsageScreen.tsx`: "{used} of 150 minutes used · renews {date}", "Buy 60 minutes ($7.99)", "Manage in Google Play" (opens `https://play.google.com/store/account/subscriptions`), and Restore purchases.
- Modify:
  - `ParentRoutes.tsx`: add the routes `plan` and `paywall`;
  - `ProfileSheet.tsx`: add a "Plan" entry for parents;
  - the call-start error handling (caregiver and parent): `NO_SUBSCRIPTION` sends a parent to the paywall and shows a nanny "Ask {child}'s parent to start the plan". `OUT_OF_MINUTES` shows a nanny "Ask {child}'s parent to add minutes" and a parent the Buy 60 minutes sheet.
- Test: `apps/mobile/test/billing.test.tsx`

- [ ] **Step 1: Write the failing tests.**
  - `paywall shows both prices, the trial button, the auto-renew text and Terms/Privacy links`.
  - `no screen text mentions RevenueCat`.
  - `nanny sees "Ask … to add minutes" on OUT_OF_MINUTES; parent sees the buy sheet`.
  - `purchases.configure is called with the family id`.
- [ ] **Step 2: Run them.** Command: `pnpm --filter mobile test -- billing`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Add `@revenuecat/purchases-capacitor` and run `npx cap sync android`. The user creates the Play products and the RevenueCat project (§10), so ask for the public Android SDK key. It's a publishable key, but it still goes in `.env`, not the repo.
- [ ] **Step 4: Run them.** Expected: PASS. Typecheck is clean.
- [ ] **Step 5: Commit** `feat(mobile): paywall, usage screen, minute packs`.

---

## Phase 8: Push notifications

### Task 18: Push notifications end to end

**Files:**
- Create:
  - `apps/api/src/lib/fcm.ts`: `sendPush(env, tokens: string[], msg: { title: string; body: string; data?: Record<string,string> }): Promise<{ invalid: string[] }>`. It signs an RS256 service-account JWT with WebCrypto from `env.FCM_SERVICE_ACCOUNT` (JSON), exchanges it at `https://oauth2.googleapis.com/token`, caches the token for its lifetime in module scope, and POSTs `https://fcm.googleapis.com/v1/projects/{project_id}/messages:send` once per token;
  - `apps/api/src/services/notify.ts`: `notifyUsers(env, userIds, msg, deps?)`. It looks up `push_token` rows, sends, and deletes tokens FCM reports as unregistered. It's injectable in `createApp` as `push?: PushSender`;
  - `apps/api/src/routes/push.ts`: `PUT /api/push-tokens` with `{ token, platform: 'android' }` and `DELETE /api/push-tokens/:token`;
  - `apps/mobile/src/lib/push.ts`: registration with `@capacitor/push-notifications` after sign-in, on Android 13+ after the permission prompt. Tapping a notification follows its `data.route`.
- Modify: hooks that call `notifyUsers`:
  - avatar ready, in `advanceAvatar` when it reaches ready: "Your avatar is ready. Try a test call.";
  - call started, in POST `/sessions` after start, to every parent when `notify_on_start`: "{caregiver} started a call with {child}";
  - summary or flag ready, wherever the alerts are inserted today;
  - the 80% usage alert from Task 16.
- Test: `apps/api/test/push.test.ts`, `apps/mobile/test/push.test.ts`

- [ ] **Step 1: Write the failing tests.**
  - `PUT /api/push-tokens upserts for the caller`.
  - `call start notifies both parents when notify_on_start, none when off`.
  - `avatar ready notifies the owner`.
  - `an unregistered token reported by FCM is deleted`.
  - `fcm.sendPush builds a JWT with the service account's client_email as iss` (with a fake fetch and a test key).
- [ ] **Step 2: Run them.** Commands: `pnpm --filter api test -- push` and `pnpm --filter mobile test -- push`. Expected: FAIL.
- [ ] **Step 3: Implement it.** The user creates the Firebase project and gives you the `google-services.json` and the service-account JSON (§10). Place `google-services.json` in `apps/mobile/android/app/`; check whether the repo ignores it before committing. Set the service account as a Worker secret, never in the repo.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: push notifications for avatar ready, call started, summaries and usage`.

---

## Phase 9: Production basics and release

### Task 19: Parent consent at signup

**Files:**
- Modify:
  - `apps/mobile/src/features/onboarding/ParentStart.tsx`, or the first parent setup step: a required checkbox reading "I'm {child}'s parent or guardian. I agree that during calls {child}'s voice is processed so the avatar can respond." The child's name comes from the step where they add their child; before that, use "my child";
  - `apps/api/src/routes/me.ts`: `POST /api/me/consent` sets `parent_consent_at`;
  - `apps/api/src/routes/children.ts`: creating the first child requires `parent_consent_at`, otherwise INVALID ("Please confirm you're the parent or guardian").
- Test: `apps/api/test/family.test.ts`, `apps/mobile/test/` (the onboarding test file that exists)

- [ ] **Step 1: Write the failing tests.** `creating a child without parent consent is refused; after POST /me/consent it succeeds`, plus the matching UI test.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement it.**
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: parent or guardian consent before adding a child`.

### Task 20: Account deletion rules

**Files:**
- Modify: `apps/api/src/services/erase.ts`, `apps/mobile/src/shell/ProfileSheet.tsx` (the warning "Cancel your subscription in Google Play first. Deleting your account doesn't stop billing." before the DELETE step, for parents)
- Test: `apps/api/test/account.test.ts`

**Interfaces:**
- Consumes: `ClerkAdmin.deleteUser` (Task 5).

- [ ] **Step 1: Write the failing tests.**
  - `one of two parents deletes: their avatar (Napster agent and companion, photo, source video and voice) and their comfort_plan rows go; child_profile, memories, stories, rules, nanny logins and the other parent's avatar stay`.
  - `last parent deletes: memories, stories, rules, nanny_login rows, the nannies' Clerk users (deleteUser called) and push tokens go`.
  - `a nanny who also belongs to another family keeps her Clerk user`.
  - `usage_entry rows survive account deletion`.
  - `a nanny deleting her own account removes her nanny_login and connections`.
- [ ] **Step 2: Run them.** Command: `pnpm --filter api test -- account`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Change step 2 of `eraseAccount` so it deletes the departing parent's avatars **without** deleting the family's sessions. Keep the sessions, and set `avatar_id` to a tombstone value `'deleted'` so the history list still works; check the session views handle a missing avatar. Update the doc comment to match.
- [ ] **Step 4: Run them.** Expected: PASS. Run the full suite: all pass.
- [ ] **Step 5: Commit** `feat(api): family-owned data survives one parent leaving; nanny and raw-file cleanup`.

### Task 21: Legal pages, store listing and the 2.0 build

**Files:**
- Modify:
  - `apps/mobile/public/privacy.html`: face and voice recordings, how avatars are made, child profile data, memories and stories, sharing with Napster during calls, raw-file deletion after 7 days, subscriptions, US-only service, COPPA parental consent, and a contact address;
  - `docs/play-store/listing.md`: Data safety answers (photos and videos, audio, personal info, app activity, shared with a service provider, deletion available), US-only, 18+ audience, the reviewer test account note, the subscription description;
  - `apps/mobile/android/app/build.gradle`: `versionCode 4`, `versionName "2.0"`;
  - the production env file for the app build: `VITE_API_BASE` (production Worker URL), `VITE_CLERK_PUBLISHABLE_KEY` (`pk_live_…`, from the user), `VITE_DEMO_ENABLED=0`, `VITE_REVENUECAT_ANDROID_KEY`.
- Create: `apps/mobile/public/terms.html`, covering subscription terms, auto-renewal, cancellation in Google Play, acceptable use (your own face and voice only) and limitation of liability, in plain language.
- Test: `apps/mobile/test/androidManifest.test.ts` (exists; extend it with the push permission `POST_NOTIFICATIONS` and the camera and mic permissions).

- [ ] **Step 1: Extend the manifest test** for `POST_NOTIFICATIONS`, `CAMERA` and `RECORD_AUDIO`. Run it: FAIL if any are missing.
- [ ] **Step 2: Add the permissions and write the pages.** Run the test: PASS.
- [ ] **Step 3: Deploy to production, with the user's OK.**
  - Apply the migrations: `npx wrangler d1 migrations apply everthere-prod --remote --env production`.
  - Deploy the API: `npx wrangler deploy --env production`.
  - Deploy the web pages to the user's domain.
  - Then smoke-test: `curl https://<prod-api>/api/health` returns `{"ok":true}`, and `/privacy` and `/terms` return 200.
- [ ] **Step 4: Build the unsigned release AAB** the same way as 1.2. Run the full test suites first (`pnpm -r test`, all pass). Hand it to the user to sign with their keystore; the keystore and password never leave the user.
- [ ] **Step 5: Commit** `chore(release): 2.0 legal pages, listing, permissions, version 4`.

---

## Order and dependencies

- Tasks 1 and 2 are gates. Then Task 3, then Task 4, which every later task depends on.
- After Task 4, these groups are independent until their app tasks: 5–6, 7–9, 10–11, 12–15 and 16–17.
- Task 18 hooks into Tasks 14, 10 and 16. Tasks 19–21 come last.
- Task 15 depends on the Task 2 outcome. Task 14 depends on Tasks 1 and 13.
