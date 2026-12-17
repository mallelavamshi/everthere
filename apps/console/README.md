# EverThere owner console

The staff-only web page for running EverThere: approving daycares, seeing calls and money, safety reports, the switches (pause calls, spending cap, banner) and the audit log. It is a React app (`src/`) plus a very small Worker (`src/worker.ts`) that serves the built files and passes `/owner-api/*` to the API through a private link (the `OWNER_API` service binding).

In production nobody reaches it without passing Cloudflare Access (an emailed sign-in code plus an allow-list); see section 7 of `docs/play-store/launch-checklist.md` for the owner's setup steps.

## Run it on your computer

You need two terminals, both from the repo root, and one local file.

1. **Make the local settings file** `apps/api/.dev.vars` (it is git-ignored; never commit it). Put in the usual local secrets for the API, plus these two lines (the first switches on the local-only routes, the second signs you in as an owner without Cloudflare Access):

   ```
   DEV_ROUTES=1
   OWNER_DEV_EMAIL=you@everthere.invalid
   ```

   Use any address you like. It is used only on your computer. Leave `ACCESS_TEAM_DOMAIN` unset: the sign-in shortcut is switched off whenever it is set, and also whenever `DEV_ROUTES` is not `1` (deployed Workers have `DEV_ROUTES = "0"`), so it can never work on a deployed Worker. Never put `OWNER_DEV_EMAIL` in `wrangler.toml`.
2. **Terminal 1, the API:** `cd apps/api && npx wrangler dev` (it listens on port 8787).
3. **Terminal 2, the console:** `pnpm --filter console dev`, then open the address it prints (usually http://localhost:5173).

The console's dev server sends `/owner-api/*` to `http://localhost:8787/owner-dev/*`, which only exists while `DEV_ROUTES=1` and `OWNER_DEV_EMAIL` are set. You are signed in as an owner with that address.

`wrangler dev` uses your local database, which starts empty. Apply the migrations to it first if you have not: `cd apps/api && npx wrangler d1 migrations apply everthere --local`.

## Other commands

| Command | What it does |
|---|---|
| `pnpm --filter console test` | Runs the page tests |
| `pnpm --filter console typecheck` | Checks the types |
| `pnpm --filter console build` | Builds the files the Worker serves into `dist/` |

## Deploying

The owner does this, after the API is deployed and the Access application exists. The steps, in plain English, are in `docs/play-store/launch-checklist.md` section 7. In short: `pnpm --filter console build`, then `npx wrangler deploy --env production` from this folder, then attach the Access-protected custom hostname. `workers_dev` and preview URLs are off on purpose, so the console is reachable only on that hostname.
