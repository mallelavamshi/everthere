# EverThere production launch: design

Date: 2026-12-13. Status: draft, waiting on the user's approval. Updated after the builder check with the user's answers (yearly plan, daycare calls, production stack, countries).
Builds on: `docs/superpowers/specs/2026-11-18-everthere-design.md` (the hackathon design). Anything not changed here stays as it is there.

## 1. Intent

EverThere won the Napster × Microsoft Azure hackathon. The user now wants to put it on Google Play as a real, paid product.

- **Market and business:** sold to US families first. The business is run from India.
- **Who sets it up:** a parent signs up, adds their kids, makes an avatar of themselves (face and voice), and writes down what the avatar should know about each child. They also set the rules and pay.
- **Who uses it day to day:** a nanny, who signs in with a login the parent made. The nanny can only start calls.
- **What comes later:** daycares as a second sales channel, with their own subscription. A daycare will give parents logins, the same way a parent gives a nanny a login here. That work comes after this release. Everything that already exists for daycares keeps working, and daycare calls are never billed to a family (section 7.5).

**What success looks like:** a US parent can install the app and set everything up without help, understanding each step as they go. Their nanny can start a comforting call in two taps. The parent pays one simple subscription, and EverThere never loses money on a family's month.

## 2. Goals, non-goals, anti-goals

### Goals

1. **Separate logins.** The parent makes a nanny login (username and password) in the app. A second parent joins with an invite code and their own login.
2. **Two ways to make an avatar, recorded live only.**
   - **Video (best):** one live 2-minute recording gives both face and voice.
   - **Photo:** a live selfie, plus either a 1-minute voice recording or a ready-made voice.
3. **A plain form for each child.**
   - **About Mia:** shared between both parents.
   - **Mia & me:** one per parent.
   - Each field has a hint and an example.
   - It includes memories and stories.
4. **Rules.**
   - Platform rules are always on, visible to parents, and not editable.
   - Parent rules: never-talk-about topics, maximum call length, calls per day, quiet hours, a "tell me when a call starts" alert, and transcript access for the nanny.
5. **One subscription, billed through Google Play with RevenueCat:**
   - $24.99 a month or $199.99 a year;
   - 150 minutes a month;
   - a 7-day free trial with 30 minutes;
   - a $7.99 pack of 60 extra minutes.
6. **Production basics.**
   - Clerk production instance.
   - Push notifications.
   - Privacy policy, Terms of Service and the Play Data safety form updated.
   - A "Report this reply" button.
   - Account deletion covers every new kind of data.
7. **One release.** Everything above ships together (user decision B).

### Non-goals (this release)

- Daycare signup, daycare pricing, daycare-made parent logins and daycare onboarding changes (the next phase). The existing daycare features stay as they are.
- Selling outside the US. The Play app is available in the US only at launch (user decision).
- A public "Try the demo" in the Play app. It's removed there. The hackathon site keeps its demo (section 7.6).
- iOS billing. RevenueCat is chosen partly so iOS can be added later.
- Uploading an avatar video or photo from the gallery.
- Medical information about children (allergies, medication).
- Grandparents or other relatives as avatars.
- Billing on the web, or invoices.
- Languages other than English.

### Anti-goals (it fails if any of these happen, even if it technically works)

- **A nanny can change anything.** They must not be able to edit plans, make avatars, see billing or remove people. The server must refuse these requests too, not only the screens.
- **An avatar of someone who didn't consent.** No avatar may be made of anyone other than the signed-in parent.
- **A running call gets cut off** because minutes ran out.
- **EverThere loses money on a family's month.** If a family uses every included minute, Napster's cost must stay below what EverThere keeps after Google's fee.
- **A parent can't tell what a step is for, or what the avatar will do with what they typed.**
- **The rules can be weakened.** Parent rules can only add to the platform rules, never remove them.
- **Tech jargon on app screens.** The memory rule `consumer-app-no-tech-ui` applies. For example, the app never shows "NV2", "digital twin", "guardrails" or "RevenueCat".

## 3. Constraints

**Stack (unchanged)**
- Capacitor app in `apps/mobile`.
- Hono API on Cloudflare Workers (`apps/api`).
- D1 database, R2 file storage, Clerk sign-in, Napster for avatars and calls.
- Shared code in `packages/shared`.

**Napster (from developers.napster.com, read 2026-12-13)**
- **Endpoint.** Digital twins are made with `POST /public/digital-twins`.
  - Required fields: `firstName`, `lastName`, `description`, `gender`, `ethnicity`, `externalClientId`.
  - Optional fields: `pictureUrl`, `videoUrl`, `voiceUrl`, `tags`, `version` (`v1` or `v2`).
- **NV1 (`v1`):** needs `pictureUrl` and `voiceUrl`. It builds quickly.
- **NV2 (`v2`):** needs `videoUrl` (or `pictureUrl`). If the video has sound, the voice is copied from it. It can take several hours to build. It must be enabled for the organisation, otherwise Napster answers `400 CompanionV2NotEnabled`. Napster says NV2 costs nothing extra.
- **Video requirements:** MP4 (H.264 or HEVC) with sound, at least 90 seconds, and exactly one face in the first frame. Napster recommends 90 seconds to 5 minutes. Errors: `VideoTooShort`, `VideoMissingAudio`, `VideoUnsupportedFormat`, `ImageValidation*`.
- **Voice recording:** mp3, wav, m4a, flac, ogg, webm or mp4, between 60 and 300 seconds, at most 10 MB, at a public HTTPS address.
- **Consent:** an organisation admin must turn on digital twins once in the Napster dashboard, otherwise Napster answers `403 DigitalTwinConsentRequired`. Napster has no per-person consent, so EverThere must capture it.
- **Readiness:** a twin can only take calls once its status is `readyToUse`. Napster sends webhooks when a companion is created or updated.
- **Session cost:** each session's `cost` (in USD) is filled in after it closes. EverThere already stores it in `comfort_session.cost_usd`.
- **Rate:** the user's Napster rate is **$3.50 an hour (about $0.058 a minute)**. The hackathon key's calls came out near $0.10 a minute (9 calls, 30.5 minutes, $3.00), so check `cost_usd` on the first production calls.
- Napster can end a live session from the backend.

**Google Play and money**
- Subscriptions for digital content must use Google Play Billing.
- Google sells to the customer and handles US sales tax. It keeps a 15% fee on subscriptions.
- The user's Play account is Indian. To sell outside India, it must first be verified with BillDesk (RBI cross-border payment rules).
- India-side tax (GST as an export of services, an LUT, reverse charge on Google's fee) is the user's job with a chartered accountant. Nothing in the code depends on it.
- Stripe is not an option: new Stripe accounts in India are invite-only, and Play doesn't allow it in-app anyway.

**Sign-in (Clerk)**
- Today sign-in is email and password, with an email code the first time on a new device (`needs_client_trust`).
- The API already creates Clerk sign-in tokens (`apps/api/src/auth/demo.ts`). The app already signs in with them (`ticketSignIn` in `clerkOps.tsx`).
- A Clerk production instance needs a domain the user owns. Today the web app only lives on `workers.dev`.

**Other limits**
- **Request size:** Workers accept requests of up to 100 MB. A 2-minute 720p video is about 60–75 MB, so video uploads must go to R2 in parts.
- **No push notifications yet:** the app has none (`@capacitor/push-notifications` is not installed).
- **Existing tests:** Vitest, 427 tests. `test/schema-sync.test.ts` requires the drizzle schema to match the migrations exactly, including column order.

## 4. Approaches considered

### Release order (the user picked B)

| | Approach | Trade-off |
|---|---|---|
| A | Two releases: launch first (logins, form, rules, billing, photo avatars with your own voice), then video avatars 2–3 weeks later | Payments aren't blocked by Napster or by the MP4 risk, but the best avatar option isn't there on day one |
| **B (chosen)** | **One release with everything** | One launch story. If NV2 enablement or MP4 recording is slow to sort out, the whole launch waits, payments included |
| C | Video avatars first, then accounts and billing | Leads with the impressive feature, but nothing can be charged until the second release |

The user chose B. **Builder's note:** because of that risk, the MP4 recording spike (section 7.2) and the Napster enablement check come first in the plan. If either one fails, come back to the user before building further.

### Payments (my recommendation, the user accepted it)

- **Google Play Billing with RevenueCat (chosen).** RevenueCat is free until $2.5k in monthly revenue. It handles receipts, renewals, refunds and the trial, and later iOS. It never holds money, so it works fine for a business run from India.
- **Play Billing built directly.** No third party, but much more server work (Play Developer API, real-time notifications through Pub/Sub, receipt checks), and it only covers Android.
- **Stripe or the web.** Ruled out (see section 3).

### Nanny login (my recommendation)

- **Usernames and passwords stored in EverThere, signed in through a Clerk ticket (chosen).**
  - The parent sets a username and password.
  - The API checks them against a hash in D1, then creates a Clerk sign-in token, and the app signs in with it.
  - **Why:** it reuses the demo sign-in path and avoids the new-device email code a nanny without email couldn't receive. It also gives the parent full control: reset or remove at any time.
- **Clerk's built-in username sign-in.** Simpler on paper, but it runs into `needs_client_trust` on new devices, and that needs an email.
- **Invite code only (what exists today).** Stays as an option for a nanny who wants their own email login, but it isn't the main path the user asked for.

## 5. Decisions made by the user

1. Each parent and each nanny has their own login. No shared credentials.
2. The parent makes the nanny's login with a username and password. The nanny can only make calls.
3. US market first, with the business run from India. Payments through Google Play.
4. Price: $24.99 a month or $199.99 a year, 150 minutes a month on both plans, a 7-day trial with 30 minutes, and a 60-minute pack for $7.99.
   - **The numbers:** at $3.50 an hour, 150 minutes cost about $8.75. Monthly keeps about $21.24 after Google's 15%, and yearly keeps about $14.17 a month. Both stay above cost at full use.
5. Avatars are recorded live only, never uploaded from the gallery.
6. The child info is a plain form, not a chat.
7. Platform rules are visible to parents when they open them, but not editable.
8. Everything ships in one release (B).
9. Daycare subscriptions and daycare calls are separate from family billing. Daycares will give parents logins in the next phase.
10. 2.0 runs on a new production stack: new Worker, D1, R2 and Clerk production instance. The hackathon stack on workers.dev keeps running for judges, demo included. The Play app has no public demo button, only a private test account for Google's reviewer.
11. The Play app is available in the US only at launch.

## 6. Roles and permissions

| Can… | Parent (owner or second parent) | Nanny (parent-made login) | Daycare teacher (unchanged) |
|---|---|---|---|
| Add or edit kids, the About Mia form, Mia & me, rules | ✓ (both parents are equal) | ✗ | ✗ |
| Make or redo their own avatar | ✓ (their own only) | ✗ | ✗ |
| Make, reset or remove nanny logins; invite a second parent | ✓ | ✗ | ✗ |
| See billing, subscribe, buy minutes | ✓ | ✗ | ✗ |
| Start a call for a child they're linked to | ✓ | ✓ (only kids the parent gave them) | ✓ (as today; never uses the family's minutes) |
| Add a note after a call | ✓ | ✓ | ✓ |
| Read call history and transcripts | ✓ | Only if the parent turned on "Nanny can read transcripts" | As today |
| Delete their own account | ✓ | ✓ | ✓ |

- **Limits (my calls):** at most 2 parents per family, 1 avatar per parent, and 3 nannies per family.
- **Enforcement:** every check above happens in the API. Existing helpers to extend: `requireParentOf`, `canStartSession`, `caregiverChildIds` in `apps/api/src/auth/access.ts`.

## 7. Features

### 7.1 Accounts

**Second parent (exists).** Keep the `co_parent` invite as it is: the parent shares a code, and the second parent signs up with their own email and password. The only change is to wording, which is reviewed so it says "Invite Mia's other parent".

**Nanny login (new).**
- **The parent's screen.** It's under Family → Nannies → Add a nanny, with these fields:
  - nanny name;
  - username (unique across EverThere, 4–20 letters, numbers or dots; the app suggests one, e.g. `jess.rivera`);
  - password (at least 8 characters, with a "make one for me" button);
  - which kids this nanny looks after (checkboxes).
- **After saving.** A card shows the username and password with "Copy" and "Share" buttons, plus one line: "Give these to Jess. She signs in on her own phone." The password is shown once only. After that the parent can **reset the password** (which signs the nanny out everywhere) or **remove the nanny**.
- **Signing in.** The sign-in screen gets a "I'm a nanny" link to a username and password form. The API checks the password against a PBKDF2 hash in D1, with a rate limit per username and per device (reuse `rate_limit`). If it's right, the API creates a Clerk sign-in token for that nanny's Clerk user, and the app signs in with `ticketSignIn`.
- **Behind the scenes.** The API creates the nanny's Clerk user with the Clerk Backend API (no real email; the builder picks how, e.g. Clerk username or external ID). It adds a `user` row and the existing `connection` rows (`kind='home'`, one for each child).
- **What the nanny sees.** Only the existing caregiver roster: the children they were given, each with that family's approved avatars, a Call button, and the note after a call.
- **The nanny's profile menu.** "Sign out" and "Delete my account". Deleting removes the login and its connections. Google requires in-app deletion for any account created in the app.
- **Existing invite option.** The `home_caregiver` invite code stays as the "Nanny has her own email?" option.

### 7.2 Avatar setup

The flow builds on the current one in `apps/mobile/src/features/avatar` (`AvatarSetup` → `PhotoStep` → `VoiceStep` → `ConsentStep` → `Creating` → `TestAndApprove`).

1. **"What does Mia call you?"** Exists.
2. **Choose how.** Two cards side by side:
   - **"Record a video: best"**, which says: about 2 minutes, moves like you, your real voice, sharpest lip-sync, ready in a few hours.
   - **"Use a photo"**, which says: about 3 minutes, ready the same day, lip-sync is softer.

   The words "NV1" and "NV2" never appear.
3. **Video path.**
   - A full-screen live recorder using the front camera at 720p.
   - An oval face guide and a light check ("Move closer to a window").
   - A scrolling teleprompter. It opens with the spoken consent line: *"Hi, I'm {full name}. I agree to EverThere making my avatar and voice for my children."* Then come about 2 minutes of easy prompts addressed to the child, for example "Tell Mia about your favourite thing you did together." The builder writes the script.
   - A ring fills up. Recording can't stop before 100 seconds, and it stops on its own at 3 minutes. Then the parent can watch it back, re-record or send.
   - Gallery upload is not offered.
4. **Photo path.**
   - A live selfie (no gallery), with the existing photo guidance.
   - Then voice: either **"Record my voice"** (read a script aloud for 60–90 seconds, with a ring that won't stop before 60 seconds) or **"Pick a voice"** (the existing stock voices).
5. **Consent.**
   - The existing full legal name and checkbox.
   - Two new fields Napster needs for twins: **gender** (male, female, non-binary) and **ethnicity** (from Napster's list), with the line "This helps the avatar look like you." Stock-voice photo avatars don't need them.
6. **"We're making your avatar."** The parent can leave. Two estimates are shown: "This can take a few hours" for video, "a few minutes" for photo. A push notification arrives when it's ready, along with the existing `avatar_ready` alert.
7. **Test call and Approve.** Exists. Only approved avatars reach nannies or teachers.

**How each path maps to Napster:**

| Path | Napster call |
|---|---|
| Video | `POST /digital-twins` with `version:'v2'` and `videoUrl` (voice comes from the video) |
| Photo + your own voice | `POST /digital-twins` with `version:'v1'`, `pictureUrl` and `voiceUrl` |
| Photo + ready-made voice | Existing `POST /companions` path, unchanged |

All three use the existing agent creation in `advanceAvatar`. A twin's own voice is the existing `custom:` case.

**Other avatar rules (my calls):**
- **Readiness checks.** Add Napster's companion webhook to `routes/webhooks.ts`, and keep `advanceAvatar` polling on `GET /avatars/:id` as a fallback.
- **Redoing an avatar.** It replaces the old one only after the new one is approved. Then the old Napster agent and companion are deleted.
- **Raw files.** The raw video, selfie and voice files in R2 are deleted 7 days after approval, and immediately if the avatar is deleted.
- **Uploads.** The video goes to R2 in about 10 MB parts through new API routes (R2 multipart upload), never as one request. Napster gets a signed R2 address, as `pictureUrl` does today.

**Spike first (blocking, in week one):** can Capacitor's Android WebView record **MP4 (H.264 + AAC)** with `MediaRecorder` on the user's phone, and does Napster accept the file?
- If it works, build the recorder in the web layer, teleprompter included.
- If it doesn't, the fallback is a small native Android recorder (CameraX) with the teleprompter drawn natively.

Check with the user before choosing the fallback, because it changes the size of the work.

### 7.3 Child info form

**Today.** Each child has a name, photo and birthday. Each child also has a `comfort_plan` per avatar (nicknames, favourites, phrases, song, never-topics, tone, today note), sent to Napster by `buildClientProfile`, `buildSessionContext` and `buildInitialSpeech` in `packages/shared/src/prompt.ts`.

**New: two forms, plain fields with a hint and an example under each.** The Android keyboard's mic handles voice typing, so there's no custom mic.

**About Mia (one per child, shared by both parents):**

| Field | Type, limit | Hint / example |
|---|---|---|
| Name, birthday, photo | exists | |
| Loves right now | chips, 12 × 40 | "Toys, shows, foods, games. e.g. Bluey, dinosaurs, mango" |
| Her people and pets | chips, 12 × 40 | "So the avatar knows who she means. e.g. Grandma Lucy, Biscuit the dog" |
| Comfort things | chips, 8 × 60 | "e.g. her blanket Bun-bun, back rubs" |
| Her words | chips, 12 × 60 | "Words only your family uses. e.g. baba = bottle" |
| Hard things right now | text, 300 | "What's going on, so the avatar is gentle if she brings it up. e.g. new baby brother" |
| Never talk about | chips, 12 × 40 | Moved here from each parent's plan. "The avatar will never bring these up." |
| Memories | list, up to 30 × 300 | "Happy moments the avatar can bring up. e.g. the beach day she found a crab and named it Kevin" |
| Stories | list, up to 5, title 60 + text 3000 | "Stories you tell her, so the avatar tells them your way" |

**Mia & me (one per parent per child):** what she calls you, your pet names for her (nicknames), your phrases, your song (title + lyrics), your tone, and the today note. These are the existing `comfort_plan` fields minus favourites and never-topics.

**Readiness meter (my call).** "Daddy's avatar knows Mia: 70%", computed from how many sections are filled. A first call needs the child's name, what she calls you, and 3 "loves". Each section also shows one sample line of what the avatar might say with it.

**Prompt budget (my call).** The per-call context is limited to about 6,000 characters, filled in this order:
1. the situation;
2. the today note;
3. never-talk-about;
4. basics and tone;
5. loves, people, comfort things, words;
6. hard things;
7. the most recent memories, until full;
8. story **titles** only.

**Story button.** A new **📖 Story** button in the call works like the existing 🎵 Song button. The nanny picks a story, and its full text is sent as a system message telling the avatar to tell it now, in its own warm words.

**Migration.** Existing plans' `favorites` and `never_topics` merge (with duplicates removed) into each child's new shared profile. The old columns stay in place, never dropped, but stop being read.

### 7.4 Rules

**"Always on" card (read-only).** It's under Settings → Rules → "Always on: rules every avatar follows". It lists the seven platform rules from `buildAgentInstructions` in plain words, plus "Anything worrying is flagged to you after each call". It has a lock icon and no edit controls. The wording comes from one shared constant, so the card and the prompt can't drift apart.

**Parent rules (per child, editable by either parent):**

| Rule | Default | How it's enforced |
|---|---|---|
| Never talk about | empty | Prompt (exists) |
| Max call length | 10 min (choices 5 / 10 / 15) | At the limit minus 60 s, a system message tells the avatar to say goodbye. At the limit plus 60 s, the API ends the Napster session. |
| Calls per day | 3 (choices 1–5, or no limit) | `POST /sessions` refuses with a friendly message. Counted in the child's time zone. |
| Quiet hours | off (e.g. 8 pm – 7 am) | `POST /sessions` refuses in that window |
| Tell me when a call starts | on | Push notification to every parent in the family |
| Nanny can read transcripts | off | Exists (`connection.transcript_access`) |

- **Wording.** Every rule shows one sentence on what it does. The screen says "Rules", never "guardrails".
- **Report this reply (new).** On a call summary, a parent taps "Report this reply" on a line from the avatar and optionally adds a note. This saves a `session_flag` with `source='manual'` and a new category `reported`. Google Play's AI content policy requires this.

### 7.5 Subscription and minutes

**Products in Play Console, set up by the user:**
- subscription `everthere_family`, with monthly ($24.99) and yearly ($199.99) base plans;
- a 7-day free trial offer;
- a one-time product `minutes_60` ($7.99).

All are wired through RevenueCat, with one entitlement: `family`.

**Who pays.** RevenueCat's user ID is the **family ID**. Either parent can subscribe, and the whole family is covered: both parents and all nannies. The demo account is never billed.

**What's free without a subscription (my call):**
- signing up;
- adding kids and filling in the forms;
- making the avatar;
- test calls during setup (up to 3, each capped at 2 minutes; they don't count against minutes).

Parent and nanny calls to a child need an active trial or subscription.

**Open question (the user checks with Napster).** Napster's docs don't say whether making a twin costs money. My call: build avatar creation as free, but put "needs a trial first" behind a server config flag. If twins turn out to cost money, the flag moves the paywall before avatar creation with no app update. Redoing an avatar is limited to 3 times a month either way.

**Minute ledger (new tables).**
- **What counts.** Calls started by a parent or a nanny (`kind='child'`) use the family's minutes. **Daycare calls don't.** A call started by a daycare teacher or a shared daycare tablet never needs the family's subscription and never uses its minutes. Daycare billing is its own thing in the next phase. Until then, daycare calls stay limited only by the global `credit_guard`.
- **Monthly windows.** The allowance is **150 minutes a month on both plans**. Yearly subscribers get a fresh 150 each month. Windows are counted by the server, from the subscription's start date, not from RevenueCat's period end. The trial gets 30 minutes in total.
- **Stored separately.** Each finished call writes a row to its own usage ledger (`usage_entry`). Deleting sessions, for example when a parent deletes their account, never refunds or erases counted minutes.
- **Packs.** Purchased packs add minutes that don't expire while the subscription is active. Pack minutes are used only after the monthly 150 run out.
- **Updates.** RevenueCat's webhook updates the subscription state (active, trial, period end, cancelled, billing problem) and adds pack minutes.

**Running out.**
- **Warnings.** Parents get a push and a banner at 80% used.
- **At 0.** `POST /sessions` refuses with `OUT_OF_MINUTES`. The nanny sees "Ask Mia's parent to add minutes". Parents get a one-tap "Buy 60 minutes" prompt.
- **During a call.** A call that's already running is **never** cut off because of minutes. Only the parent's max-length rule ends calls.

**Paywall screen.**
- **Text:** "EverThere Family. About 35 calls a month. Both parents, unlimited kids, up to 3 nannies."
- **Buttons:** monthly and yearly, with "Start 7-day free trial".
- **Required disclosures:** auto-renewal wording, and links to Terms and Privacy.

**Usage screen.** Under Settings → Plan:
- "92 of 150 minutes used, renews Jan 4";
- the pack button;
- "Manage in Google Play".

**Global credit guard.** The existing `credit_guard` stays as a global safety cap. It's raised to a production value the user chooses.

### 7.6 Production basics

- **Clerk production instance.**
  - **The user:** buys a domain and sets up DNS. Clerk production instances only run on a domain you own; `workers.dev` isn't allowed. Google Play itself doesn't care which sign-in the app uses. It requires in-app account deletion, a reviewer login and accurate Data safety answers.
  - **The builder:** switches the publishable and secret keys, sets allowed origins for the Capacitor app, and moves the web app to the domain if needed.
- **Push notifications.**
  - **Why Firebase:** Firebase Cloud Messaging is how Android delivers push notifications to apps from Google Play. Only that part of Firebase is used, and it's free.
  - **Setup:** `@capacitor/push-notifications`, with Firebase Cloud Messaging sent from the Worker (FCM HTTP v1 with a service account) and a new `push_token` table.
  - **Used for:** avatar ready, call started, a summary or flag ready, 80% of minutes used.
- **Parent consent at signup.** A new checkbox: "I'm Mia's parent or guardian. I agree that during calls her voice is processed to make the avatar respond." It's stored with a timestamp (US COPPA: verifiable parental consent).
- **Legal pages.**
  - **Privacy policy (update):** face and voice recordings, how avatars are made, child profile data, memories and stories, sharing with Napster during calls, the 7-day raw-file deletion, subscriptions.
  - **Terms of Service (new page):** `apps/mobile/public/terms.html`.
  - **Play Data safety form:** updated to match. `docs/play-store/listing.md` gets the new answers.
- **Account deletion (`apps/api/src/services/erase.ts`).** My call: the family owns kids, About Mia, memories, stories, rules and nanny logins, not the parent who typed them.
  - **When one parent of two deletes their account:** delete that parent's avatar (Napster twin and agent, raw video, selfie and voice files), their Mia & me plans, their consent records and their push tokens. Everything the family owns stays for the other parent.
  - **When the last parent leaves:** delete everything as today, plus memories, stories, rules, the family's nanny logins (their Clerk users too, unless the nanny also belongs to another family) and push tokens.

  Before deleting, the app warns: "Cancel your subscription in Google Play first. Deleting your account doesn't stop billing."
- **Store settings.** The Play target audience is 18+. Don't opt into "Designed for Families". The child never holds the phone; the nanny does. **Countries: US only.**
- **New production stack.** A new Worker, D1 database, R2 bucket and Clerk production instance, with new secrets, all on the user's domain. Migrations run from 0001 on the fresh database. The hackathon stack (`everthere-api`, D1 `everthere`, R2 `everthere-media`, workers.dev) keeps running unchanged for judges. Nothing is migrated from it. The builder decides how the two stacks share one codebase (e.g. wrangler environments).
- **No public demo in the Play app.** The production build hides "Try the demo" (`Welcome.tsx`, `TryDemoSheet.tsx`), and the production API turns off `/demo/sign-in`. Google's reviewer gets a private, normal test account with a subscription granted through a Play license tester. Its login details go in Play Console, never in the repo.
- **Version.** 2.0 (versionCode 4). The signed AAB is built the same way as 1.2.

## 8. Data model changes (sketch; the builder finalises)

New migrations start at `0007_*`. They run on the fresh production D1. Note: the hackathon D1 already has a migration named `0007_avatar_own_prompt.sql` applied, from a reverted experiment, plus an unused `avatar.own_prompt` column. If the new migrations are ever applied to the hackathon D1 too, give them different file names so they don't clash, and leave `own_prompt` alone. Don't drop it without asking the user.

- `nanny_login` (user_id PK, family_id, username UNIQUE, password_hash, created_by, created_at, password_changed_at)
- `child_profile` (child_id PK, loves, people, comfort_things, words, never_topics, hard_things, updated_at). Lists are stored as JSON text.
- `child_memory` (id, child_id, text, created_by, created_at)
- `child_story` (id, child_id, title, body, created_by, created_at)
- `child_rules` (child_id PK, max_call_min, calls_per_day, quiet_start, quiet_end, notify_on_start)
- `avatar` new columns: `kind` ('photo_stock' | 'photo_voice' | 'video'), `source_video_key`, `source_voice_key`, `raw_delete_after`
- `family_subscription` (family_id PK, status, is_trial, period_start, period_end, product_id, updated_at)
- `minute_pack` (id, family_id, minutes, purchased_at, store_txn_id UNIQUE)
- `usage_entry` (session_id PK, family_id, minutes, window_start, created_at). It isn't deleted with sessions.
- `push_token` (token PK, user_id, platform, updated_at)
- `user` new column: `parent_consent_at`
- `session_flag.category` gains `reported`

## 9. Risks

| Risk | Effect | Mitigation |
|---|---|---|
| NV2 or digital twins not enabled on the user's Napster org | Video avatars can't ship, and under B the whole launch waits | The user checks the dashboard or asks Napster this week. The first build task tests one twin call. |
| The WebView can't record MP4 | The recorder needs native code | Spike in week one, with the CameraX fallback. Check with the user before taking it. |
| A video build takes hours or fails | Parent frustration | Clear "few hours" wording, push when ready, Napster's error codes turned into plain retry messages ("We couldn't see your face clearly. Try again near a window.") |
| The real Napster rate is above the user's $3.50 an hour (the hackathon key showed about $0.10 a minute) | Margin shrinks: yearly breaks even at about $0.094 a minute | Check `cost_usd` per minute on the first production calls. The plan's minutes can be changed in config without an app update. |
| The Clerk production domain isn't ready | Can't launch | The user buys the domain early (section 10) |
| Play rejects the app over AI or child data | Launch delayed | Report button, 18+ audience, parental consent, accurate Data safety answers, a clear test account for the reviewer |
| A nanny shares her password | Someone else can call | The parent can reset it (signs out everywhere). Calls-per-day and quiet hours limit misuse. |

## 10. What the user does (outside the code)

1. **Napster.** Confirm that NV2 and digital twins are enabled, ask whether twin creation is billed, and confirm the $3.50 an hour rate applies to the key used in production.
2. **Domain.** Buy one (e.g. `everthere.app`) for the Clerk production instance and the legal pages.
3. **Play account.**
   - Set the app's countries to the US only.
   - Use a company developer account, with a D-U-N-S number (the user's decision; reportedly it also skips the 12-tester closed test).
   - Finish BillDesk verification in the Play payments profile. It's required to sell outside India. The user's GST, IEC and business bank account cover the documents it asks for.
4. **Billing setup.** Create the Play products (section 7.5) and a RevenueCat account, and link them. Create a Firebase project for push notifications.
5. **Tax.** The user's chartered accountant handles GST (LUT for exports, reverse charge on Google's fee).

## 11. Left to the builder (my calls, open to change)

- the teleprompter script and every hint and example text in the forms;
- how the nanny's Clerk user is created without an email;
- the R2 multipart upload details;
- the FCM implementation;
- the readiness-meter formula;
- the exact prompt layout within the 6,000-character budget;
- the order of work inside the one release, provided the MP4 spike and the Napster enablement check come first;
- the visual design of new screens, which follows the existing app style.

## Owner decisions after the build (2026-12-14)

- **Price:** one plan, $39 a month with 200 minutes. There's no yearly plan. The 7-day trial with 30 minutes and the $7.99 60-minute pack stay the same.
- **Daycare calls:** a daycare has no minutes of its own. A teacher's or classroom tablet's call needs the family's plan and uses its minutes, and still follows the daycare's own rules.
- **Daycares in the owner-console work:** approval before inviting families, invites by emailed link tied to the parent's email, a flat commission per paying family, no free trial for daycare-invited families, and a demo parent and child with 200 demo minutes per daycare.
