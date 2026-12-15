# EverThere 2.0 go-live checklist

Ordered. "You" = the account owner (logins, keys, money, keystore). "Claude" = can run it once the item before it is done.
Names of secrets only; never paste a value into the repo or a chat. Nothing below has been run yet.

## 0. Fill the legal placeholders (once the company details and domain exist)

- [ ] You: decide `[Company legal name]`, `[Company address]`, `[support email]`, `[effective date]`, and the domain (`[domain]`).
- [ ] Replace them in `apps/mobile/public/privacy.html`, `terms.html` and `delete-account.html` (`[support email]` is also in `mailto:` links), and `[domain]`/`[support email]` in `docs/play-store/listing.md`.
- [ ] Set `TERMS_URL` and `PRIVACY_URL` in `apps/mobile/src/features/billing/links.ts` to `https://[domain]/terms` and `https://[domain]/privacy`.

## 1. Cloudflare production resources

- [ ] `cd apps/api && npx wrangler d1 create everthere-prod`, then put the printed id in `apps/api/wrangler.toml` `[[env.production.d1_databases]] database_id` (replace `REPLACE_WITH_PROD_D1_ID`).
- [ ] `npx wrangler r2 bucket create everthere-media-prod` (name must match `[[env.production.r2_buckets]]`).
- [ ] `npx wrangler d1 migrations apply everthere-prod --remote --env production` (applies all, including 0007 and 0008; check the list it prints).
- [ ] In `[env.production.vars]` replace `REPLACE_WITH_PROD_API_HOST` (PUBLIC_API_BASE) and `REPLACE_WITH_DOMAIN` (APP_ORIGINS, CLERK_AUTHORIZED_PARTIES) with the real hosts.
- [ ] Verify `[env.production.vars]` has `BILLING_ENABLED="1"`, `REQUIRE_PARENT_CONSENT="1"`, `DEMO_ENABLED="0"` (anything but "1" stops the nightly demo reset), `DEV_ROUTES="0"`. Do not copy the top-level `DEMO_ENABLED="1"` (hackathon only).
- [ ] You choose the **spending cap** (US dollars of avatar-provider spend) before the first real call; see section 4, step 2. The fresh database starts at $120, and on production that cap is monthly: it resets on the 1st (UTC), and past months are kept (the hackathon stack's cap stays lifetime).

## 2. Third-party accounts (You)

- [ ] Clerk: create a production instance on the domain; enable sign-in with **username** (plus email); copy the `pk_live_` publishable key and the `sk_live_` secret key.
- [ ] Napster: confirm the production key has digital twins enabled; create the companion webhook pointing at `https://<prod-api>/api/webhooks/napster` and note its signing secret.
- [ ] Google Play Console: create the app (US only), and the products: subscription `everthere_family` with a monthly ($39.00) base plan and a 7-day free-trial offer (no yearly plan); in-app product `minutes_60` ($7.99). Add the reviewer account in App access (see `listing.md`).
- [ ] RevenueCat: new project linked to Play; entitlement `family`; attach `everthere_family` (monthly, yearly) and `minutes_60`; copy the Android public SDK key; webhook URL `https://<prod-api>/api/webhooks/revenuecat` with Authorization header `Bearer <value you choose>` (that value is `REVENUECAT_WEBHOOK_AUTH`).
- [ ] Firebase: new project, Android app `app.everthere`; download `google-services.json` into `apps/mobile/android/app/` (it is gitignored: check `git status` does not list it); create a service account key (JSON) for FCM.

## 3. Worker secrets for production

Run each from `apps/api` as `npx wrangler secret put <NAME> --env production` (it prompts for the value):

- [ ] `CLERK_SECRET_KEY` (sk_live_)
- [ ] `NAPSTER_API_KEY`
- [ ] `NAPSTER_WEBHOOK_SECRET`
- [ ] `META_API_KEY`
- [ ] `MEDIA_SIGNING_KEY` (new random 32+ chars, not the hackathon one)
- [ ] `ADMIN_TOKEN` (new random)
- [ ] `ACTING_TOKEN_KEY` (new random)
- [ ] `REVENUECAT_WEBHOOK_AUTH`
- [ ] `FCM_SERVICE_ACCOUNT` (the whole service-account JSON)

## 4. Deploy the API and pages (with the user)

- [ ] 1. `cd apps/api && npx wrangler deploy --env production`. Attach the custom domain/route for the API host.
- [ ] 2. Credit guard, right after the deploy (the migrations ran in section 1): set the cap you chose, with the production `ADMIN_TOKEN` (typed into your own shell, never pasted into a file or chat):
  `curl -X PUT https://<prod-api>/api/admin/credit-guard -H "X-Admin-Token: $ADMIN_TOKEN" -H "Content-Type: application/json" -d '{"capUsd": <your value>}'`
  It answers `{"capUsd":...,"spentUsd":...,"period":"monthly"}`; check it any time with the same URL and `-X GET`. On production the cap is **monthly**: `spentUsd` is this month's spend across all families and starts again from 0 on the 1st (UTC), with the finished month kept as history. When this month's spend reaches the cap, every call (paying families included) shows "taking a little rest" until the 1st or until you raise the cap. The owner console warns once a month at 80%. (The hackathon stack has no `CREDIT_GUARD_PERIOD`, so its cap stays lifetime.)
- [ ] Web pages (privacy, terms, delete-account): from `apps/mobile`, build with the production env (section 5) and `npx wrangler deploy -c wrangler.web.toml`; point `https://[domain]` at that Worker.
- [ ] Hackathon stack, **before** its next deploy from this branch: migrate the hackathon database first, from `apps/api`: `npx wrangler d1 migrations apply everthere --remote` (top level, no `--env`). Every signed-in request and the nightly demo reset read the new 2.0 tables, so deploying without this breaks the judges' stack. It applies `0007_production` and `0008_usage_included` next to the already-applied `0007_avatar_own_prompt` (a different name, so there is no clash; `0007_production` adds no `own_prompt` column and no table that already exists). Never drop the unused `avatar.own_prompt` column.
- [ ] Hackathon stack: then deploy (`npx wrangler deploy`, top level). It must include `DEMO_ENABLED = "1"`, which is now in `wrangler.toml`; the nightly reset is skipped without it.
- [ ] Smoke tests: `curl https://<prod-api>/api/health` returns `{"ok":true}`; `/privacy`, `/terms`, `/delete-account` on the domain return 200; `curl -X POST https://<prod-api>/api/demo/sign-in` is 404; RevenueCat "send test event" returns 200 (wrong header returns 401); a Napster test event reaches the webhook; sign up, create an avatar, start the trial, make a call, delete the account (on a test account).

## 5. App build environment

Where VITE_ values come from: `apps/mobile/vite.config.ts` reads them from the **repo-root** `.env` (`envDir = ../..`, the hackathon values: do not edit it), and **a shell variable overrides the file**. `vite build` runs in mode `production`, and a production build refuses to start if `VITE_API_BASE` is empty or local.

Do **not** create a repo-root `.env.production`: Vite would load it into every later build, so a hackathon web redeploy would silently point at the production API and hide the demo. Don't use `--mode store` either: the release guard and the no-source-maps setting only apply in mode `production`.

- [ ] Keep the store values in a file **outside the repo**, e.g. `V:\everthere-release\store.env` (values from sections 1-2): `VITE_API_BASE=https://<prod-api>`, `VITE_CLERK_PUBLISHABLE_KEY=pk_live_...`, `VITE_DEMO_ENABLED=0`, `VITE_BILLING_ENABLED=1`, `VITE_PUSH_ENABLED=1`, `VITE_REVENUECAT_ANDROID_KEY=...`.
- [ ] Load them into the shell only for the store build (section 6), so nothing else sees them:
  - Git Bash: `set -a; . /v/everthere-release/store.env; set +a; pnpm --filter mobile build`
  - PowerShell: `Get-Content V:\everthere-release\store.env | ForEach-Object { $k, $v = $_ -split '=', 2; Set-Item "env:$k" $v }; pnpm --filter mobile build`
  Close that shell afterwards. A plain `pnpm --filter mobile build` in a fresh shell is the hackathon build again.

## 6. Build the unsigned AAB (Claude), then sign it (You)

- [ ] Full tests green first: `pnpm --filter api test`, `pnpm --filter mobile test`, `pnpm --filter shared test`, and typechecks.
- [ ] Confirm `apps/mobile/android/app/build.gradle` says `versionCode 4`, `versionName "2.0"` and `google-services.json` is present.
- [ ] In the shell that loaded the store values (section 5): `pnpm --filter mobile build` then `pnpm --filter mobile cap:sync` (this is the `cap sync android` step; never with `CAP_DEV_HTTP_API=1`), then `cd apps/mobile/android && ./gradlew bundleRelease`; copy `app/build/outputs/bundle/release/app-release.aab` to `V:\everthere-release\EverThere-2.0-unsigned.aab`.
- [ ] You: sign it with your keystore using the `jarsigner` command in `listing.md` ("Sign the bundle"); the keystore and password stay with you.
- [ ] Upload to Internal testing, test on a real phone (sign-in, record, trial purchase with a license tester, call, push, delete account), then Production.

## Placeholders still in the repo

`[Company legal name]`, `[Company address]`, `[support email]`, `[effective date]` (privacy.html, terms.html; `[support email]` also in delete-account.html and listing.md); `[domain]` (listing.md); `REPLACE_WITH_PROD_D1_ID`, `REPLACE_WITH_PROD_API_HOST`, `REPLACE_WITH_DOMAIN` (apps/api/wrangler.toml); `TERMS_URL`/`PRIVACY_URL` in `links.ts` (still `https://everthere.app/...`).
