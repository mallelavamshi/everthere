import type { UserRow } from './db/schema';

export interface Env {
  // bindings
  DB: D1Database;
  MEDIA: R2Bucket;
  AI: Ai;
  // vars
  PUBLIC_API_BASE: string;
  NAPSTER_FLAG_FUNCTION_ID: string;
  /** Shared FAQ collection and knowledge base attached to every agent (task 32); empty: not attached. */
  NAPSTER_FAQ_COLLECTION_ID?: string;
  NAPSTER_KNOWLEDGE_BASE_ID?: string;
  DEV_ROUTES?: string;
  SPIKE_AGENT_ID?: string; // dev only: agent for POST /api/dev/napster-token (DEV_ROUTES=1)
  CLERK_AUTHORIZED_PARTIES?: string; // optional comma-separated azp allowlist
  /** Comma-separated CORS origins; unset: the hackathon list in index.ts. */
  APP_ORIGINS?: string;
  /** '0' turns the demo off (production); unset or anything else: on. */
  DEMO_ENABLED?: string;
  /** '1': the avatar needs a trial/subscription (production); validated where used. */
  AVATAR_NEEDS_TRIAL?: string;
  /** '1': calls need a plan and minutes, and test calls are capped (production only); unset: off (hackathon demo). */
  BILLING_ENABLED?: string;
  /** '1': the first child needs the parent's consent (production only); unset: off (the published hackathon app never asks). */
  REQUIRE_PARENT_CONSENT?: string;
  /** Cloudflare Access team domain and application audience for the owner console; empty: every owner request is refused. */
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  /** 'monthly': the spending cap resets on the 1st (UTC) and past months are kept; anything else: lifetime (hackathon). */
  CREDIT_GUARD_PERIOD?: string;
  /** Comma-separated staff emails that are always owners. A Worker secret in production (never committed to wrangler.toml). */
  OWNER_EMAILS?: string;
  /** Local dev only: signs requests without an Access token in as this owner. Never set in production. */
  OWNER_DEV_EMAIL?: string;
  /** Where owner emails come from, the support address families see, and the host of `/i/<token>` links. Empty: email is off. */
  EMAIL_FROM?: string;
  /** Cloudflare Email Service binding that sends the director, approval and family invite emails. Absent: email is off. */
  EMAIL?: import('./services/email').SendEmailBinding;
  SUPPORT_EMAIL?: string;
  APP_LINK_HOST?: string;
  /** SHA-256 fingerprint of the Android signing certificate, for /.well-known/assetlinks.json. Empty: that file is a 404. */
  ANDROID_CERT_SHA256?: string;
  // secrets
  /** Authorization header RevenueCat sends to the webhook; validated where used. */
  REVENUECAT_WEBHOOK_AUTH?: string;
  /** Firebase service account JSON for FCM push; validated where used. */
  FCM_SERVICE_ACCOUNT?: string;
  NAPSTER_API_KEY: string;
  NAPSTER_WEBHOOK_SECRET: string;
  CLERK_SECRET_KEY: string;
  META_API_KEY: string;
  MEDIA_SIGNING_KEY: string;
  ADMIN_TOKEN: string;
  ACTING_TOKEN_KEY: string;
}

/** actingUserId/actingOrgId are set together, only for a fully valid X-Acting-Token (see auth/acting.ts). */
export type AppVariables = { userId: string; actingUserId?: string; actingOrgId?: string; me: UserRow };
export type AppEnv = { Bindings: Env; Variables: AppVariables };
