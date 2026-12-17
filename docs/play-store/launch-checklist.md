# EverThere 2.0 go-live checklist

Ordered. "You" = the account owner (logins, keys, money, keystore). "Claude" = can run it once the item before it is done.
Names of secrets only; never paste a value into the repo or a chat.

**Done on 2026-12-17** (ticked below):
- **Domain and hosting.** `everthereapp.com` is registered at IONOS, with its nameservers moved to Cloudflare. The website Worker `everthere-web-prod` serves `everthereapp.com/*`, and `www.` redirects to it.
- **API.** `everthere-api-prod` is on `api.everthereapp.com`. It also serves the invite links (`everthereapp.com/i/*`, `/n/*`) and `/.well-known/assetlinks.json`.
- **Data.** The production D1 `everthere-prod` is migrated (0001-0009), and the R2 bucket `everthere-media-prod` exists.
- **Email.** Sending works through Cloudflare Email Service; the domain is onboarded under Email Sending.
- **Secrets.** These production secrets are set: `NAPSTER_API_KEY` and `META_API_KEY` (copied from the hackathon), and `MEDIA_SIGNING_KEY`, `ADMIN_TOKEN` and `ACTING_TOKEN_KEY` (new random values that nobody has seen).
  - The production `ADMIN_TOKEN` is unknown. Set a new one with `wrangler secret put ADMIN_TOKEN --env production` before using the credit-guard `curl`.
- **Owner console (Cloudflare Access).** Zero Trust Free is active. The team domain is `m-vamshikrishna22.cloudflareaccess.com`. The Access application "EverThere console" protects `console.everthereapp.com`. Its policy "Console owners" allows only the owner's address. Sign-in is by emailed code (one-time PIN), and the cookie is HTTP-only with SameSite Lax. `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` are filled in, the `OWNER_EMAILS` secret is set, and `everthere-console-prod` is deployed on that host. Anyone not signed in is sent to the Access login page. The owner routes are not reachable on `api.everthereapp.com`.
  - The Access login page shows the Zero Trust org name, currently a leftover "shieldops-ai". Rename it under Zero Trust, Settings, Team name and domain, then Team name.
- **Temporary Clerk keys.** Until Clerk production exists, the production API and website use the **hackathon (development) Clerk instance**. That is the `CLERK_SECRET_KEY` secret and the website build's publishable key. Replace both at the Clerk step in section 2, then clear the test users from `everthere-prod`.

## 0. Fill the legal placeholders (once the company details and domain exist)

- [ ] You: decide `[Company legal name]`, `[Company address]` and `[effective date]`. (Done: the domain is `everthereapp.com` and the support email is `support@everthereapp.com`; both are filled in.)
- [ ] Replace the three that remain in `apps/mobile/public/privacy.html` and `terms.html`, then redeploy the website (section 4).
- [x] Set `TERMS_URL` and `PRIVACY_URL` in `apps/mobile/src/features/billing/links.ts` to `https://[domain]/terms` and `https://[domain]/privacy`.

## 1. Cloudflare production resources

- [x] `cd apps/api && npx wrangler d1 create everthere-prod`, then put the printed id in `apps/api/wrangler.toml` `[[env.production.d1_databases]] database_id` (replace `REPLACE_WITH_PROD_D1_ID`).
- [x] `npx wrangler r2 bucket create everthere-media-prod` (name must match `[[env.production.r2_buckets]]`).
- [x] `npx wrangler d1 migrations apply everthere-prod --remote --env production` (applies all, including 0007, 0008 and 0009 (the owner console); check the list it prints). On a database that already holds real data, take a backup first (section 7, step 9).
- [x] In `[env.production.vars]` replace `REPLACE_WITH_PROD_API_HOST` (PUBLIC_API_BASE) and `REPLACE_WITH_DOMAIN` (APP_ORIGINS, CLERK_AUTHORIZED_PARTIES) with the real hosts.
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

- [x] 1. `cd apps/api && npx wrangler deploy --env production`. The routes in `wrangler.toml` attach `api.everthereapp.com` and the invite paths on the main domain.
- [ ] 2. Credit guard, right after the deploy (the migrations ran in section 1): set the cap you chose, with the production `ADMIN_TOKEN` (typed into your own shell, never pasted into a file or chat):
  `curl -X PUT https://<prod-api>/api/admin/credit-guard -H "X-Admin-Token: $ADMIN_TOKEN" -H "Content-Type: application/json" -d '{"capUsd": <your value>}'`
  It answers `{"capUsd":...,"spentUsd":...,"period":"monthly"}`; check it any time with the same URL and `-X GET`. On production the cap is **monthly**: `spentUsd` is this month's spend across all families and starts again from 0 on the 1st (UTC), with the finished month kept as history. When this month's spend reaches the cap, every call (paying families included) shows "taking a little rest" until the 1st or until you raise the cap. The owner console warns once a month at 80%. (The hackathon stack has no `CREDIT_GUARD_PERIOD`, so its cap stays lifetime.)
- [x] Website on `https://everthereapp.com` (privacy, terms, delete-account and the web app). From `apps/mobile`, build with the production values, then deploy:
  `VITE_API_BASE=https://api.everthereapp.com VITE_DEMO_ENABLED=0 VITE_BILLING_ENABLED=1 VITE_SUPPORT_EMAIL=support@everthereapp.com pnpm build`
  `npx wrangler deploy -c wrangler.web.toml --env production`
  Once Clerk production exists, add `VITE_CLERK_PUBLISHABLE_KEY=pk_live_...` to the build. Without `--env production`, the deploy goes to the hackathon site.
- [ ] Hackathon stack, **before** its next deploy from this branch: migrate the hackathon database first, from `apps/api`: `npx wrangler d1 migrations apply everthere --remote` (top level, no `--env`). Every signed-in request and the nightly demo reset read the new 2.0 tables, so deploying without this breaks the judges' stack. It applies `0007_production`, `0008_usage_included` and `0009_owner_console` next to the already-applied `0007_avatar_own_prompt` (a different name, so there is no clash; `0007_production` adds no `own_prompt` column and no table that already exists). Never drop the unused `avatar.own_prompt` column.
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

## 7. Owner console and daycare program

The owner console is the staff-only web page where you approve daycares, see calls and money, and use the switches. The daycare program lets daycares invite families by emailed link. Do these in order. Steps marked **(your account)** need you to sign in yourself; nobody else can do them for you. Steps 1 to 5 and 13 to 15 were done on 2026-12-17 (see the top of this file); steps 6 to 12 are the daycare program and the remaining items.

Names only below: never paste a key, password or email address into the repo or a chat. In `apps/api/wrangler.toml`, the production section (`[env.production.vars]`) holds the placeholders you replace.

1. **(your account) Cloudflare Zero Trust, the sign-in gate.** In the Cloudflare dashboard open Zero Trust. If it asks, create your team (the free plan is enough) and pick a team name. Sign-in uses the built-in emailed code (one-time PIN); Google can be added later under Settings, then Authentication. Your team domain looks like `<team name>.cloudflareaccess.com`.
2. **(your account) Pick the console address.** Choose a host name on your domain for the console, for example `console.<your domain>`. It must be a custom hostname: the console Worker is built so it has no public `workers.dev` address.
3. **(your account) Create the Access application.** In Zero Trust, go to Access, then Applications, then Add an application, then Self-hosted. Enter the console host name from step 2. Add a policy (Action: Allow) that includes **Emails** and list yours and your support staff's addresses. Nobody who isn't on that list can get past Cloudflare, even if they are in the console's staff list. Then, in the application's settings under **Cookie settings**, set **SameSite** to **Lax** (or **Strict**); the default lets other websites send your console sign-in along with their own requests. Save, then open the application and copy its **Application Audience (AUD) tag**.
4. **Put the Access details in the API config.** In `apps/api/wrangler.toml`, under `[env.production.vars]`, set `ACCESS_TEAM_DOMAIN` (from step 1) and `ACCESS_AUD` (from step 3); both are empty strings now. While either is empty or still a placeholder, the API refuses every console request, which is the safe default.
5. **Set the owners.** `OWNER_EMAILS` is the comma-separated list of the email addresses that are always owners, your own address first. It is stored as a Worker secret, not in `wrangler.toml`, so no address ends up in the repo. From `apps/api`, run `npx wrangler secret put OWNER_EMAILS --env production` and type the list when it asks (on your own machine; do not put it in a chat). Do not add an `OWNER_EMAILS` line to `wrangler.toml`: a setting there with the same name blocks the secret. The first owner needs this to get in. Support staff are added later inside the console, and each also needs adding to the Access policy in step 3.
6. **Email (done).** Emails go out through Cloudflare Email Service, using the `EMAIL` binding in `[env.production]`. There is no API key. `everthereapp.com` is onboarded under Compute, Email Service, Email Sending, which added the `cf-bounce` SPF, DKIM and MX records and `_dmarc` (`p=reject`). `EMAIL_FROM` is `EverThere <hello@everthereapp.com>`. Sending to any address needs Workers Paid, which this account has. The old notes below are kept for reference.
   - Without the binding and `EMAIL_FROM`, invite and approval emails are not sent and the console says so. **Never deploy with a `REPLACE_WITH_...` placeholder still in `wrangler.toml`**: a placeholder is not empty, so the app will try to use it.
7. **Support address and invite host (done: `support@everthereapp.com`, `everthereapp.com`).** Receiving mail at `support@` still needs a mailbox or Cloudflare Email Routing. In `[env.production.vars]`, replace `REPLACE_WITH_SUPPORT_ADDRESS` (`SUPPORT_EMAIL`, shown in the "approved" email a daycare director gets) and `REPLACE_WITH_INVITE_HOST` (`APP_LINK_HOST`, the host emailed invite links use, for example `app.<your domain>`; the host name only, no `https://`). Put the same support address in the store build env as `VITE_SUPPORT_EMAIL` (section 5). The invite host must point at the production API Worker (add it as a custom domain for `everthere-api-prod`), because the API serves `/i/<token>` and the assetlinks file.
8. **`APP_LINK_HOST` in the Android build too.** The Android app only opens invite links for the host it was built with. In the shell for the store build (section 6), run Gradle with the same host: `./gradlew bundleRelease -PAPP_LINK_HOST=everthereapp.com`. Without it the build uses the placeholder `everthere.invalid` and links will not open the app.
9. **Database changes, staging first, with a backup.** Migration `0009_owner_console` adds the console's tables and changes existing daycares to "approved". Apply it to each database **before** deploying the code that needs it, the hackathon one first, from `apps/api`:
   - Back up first: `npx wrangler d1 export everthere --remote --output <a file outside the repo>`; for production use `everthere-prod` and add `--env production`.
   - Hackathon (the staging stack): `npx wrangler d1 migrations apply everthere --remote`. Check the list it prints shows `0009_owner_console`, then open the hackathon app once to confirm it still works.
   - Production: `npx wrangler d1 migrations apply everthere-prod --remote --env production`.
10. **(your account) Google Play and RevenueCat: the `daycare` offering with no trial.** Daycare families pay $39 a month with no free trial. Do this and check it **before you invite the first family**.
    - Play Console: on the `everthere_family` subscription, add a **separate base plan** (monthly, $39) with **no free-trial offer**.
    - RevenueCat: add its own product mapped to that base plan, and put it in an Offering named exactly `daycare`, as the **Monthly** package type. The app only looks at the Monthly package; any other package type is silently skipped.
    - The default offering keeps the 7-day trial for families who sign up directly.
    - If the `daycare` offering is missing, the app does **not** fall back to the default (that would sell the trial to a daycare family). The family sees "Plans aren't available right now" and cannot subscribe, and the console's Health page shows an error. So check the offering exists before any invite goes out.
11. **(your account) Android App Links fingerprint.** In Play Console, open Setup, then App signing, and copy the **SHA-256 certificate fingerprint of the app signing key** (not the upload key). In `[env.production.vars]` set `ANDROID_CERT_SHA256` to it. The API then serves `https://<invite host>/.well-known/assetlinks.json` (check it opens in a browser after the deploy); while it is empty that file returns "not found" and invite links open in the browser instead of the app.
12. **Spending cap period.** `CREDIT_GUARD_PERIOD = "monthly"` is already in `[env.production.vars]`: the cap resets on the 1st (UTC), with an 80% warning in the console. Leave it; do not add it to the top-level hackathon section.
13. **Deploy the API, then the console.** From `apps/api`: `npx wrangler deploy --env production` (section 4). Then deploy the console Worker, which needs the API to exist first because it reaches it through a private link (a service binding named `OWNER_API`, already set in `apps/console/wrangler.toml`, pointing at `everthere-api-prod`): from the repo root, `pnpm --filter console build`, then `cd apps/console && npx wrangler deploy --env production`. If you also want a console for the hackathon stack, deploy without `--env`; it points at `everthere-api`, so that API needs the Access values (steps 4 and 5) in its own `[vars]` as well.
14. **(your account) Attach the console address.** In Cloudflare, open Workers & Pages, then `everthere-console-prod`, then Settings, then Domains & Routes, and add the host name from step 2. It must be the same host the Access application protects.
15. **Check it.** Open the console address in a private window: you should see Google sign-in first, then the console. Try an address that is not on the policy: Cloudflare must refuse it. On the Staff page, add your support person and also add them to the Access policy.

### Privacy note for invite links

An invite link carries a one-time token. The token can show up in Cloudflare Workers logs (the request path) and in the Google Play install referrer on the phone. It only works once and for the invited email address, and it expires after 30 days, but keep Workers log retention short (the dashboard default is fine; do not export logs to long-term storage) and do not paste invite links into chats or tickets.

## Placeholders still in the repo

`[Company legal name]`, `[Company address]`, `[effective date]` (privacy.html, terms.html); the empty `ANDROID_CERT_SHA256` in `apps/api/wrangler.toml`; `VITE_SUPPORT_EMAIL=support@everthereapp.com` in your store build env (section 5).
