/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_CLERK_PUBLISHABLE_KEY: string;
  /** API origin as seen from the device, e.g. http://10.0.2.2:8787 on the Android emulator. */
  readonly VITE_API_BASE?: string;
  /** '0' hides "Try the demo" (production build); unset: shown. */
  readonly VITE_DEMO_ENABLED?: string;
  /** '1' shows the Plan screens (paywall, usage, minute packs). Unset: hidden (hackathon build has no billing). */
  readonly VITE_BILLING_ENABLED?: string;
  /** The store SDK's public Android key. Never committed. */
  readonly VITE_REVENUECAT_ANDROID_KEY?: string;
  /** Where a paused account is told to write. Optional: unset, the paused screen just says "contact support". */
  readonly VITE_SUPPORT_EMAIL?: string;
  /** '1' registers for push (needs android/app/google-services.json in the build). Unset: no push, no Firebase calls. */
  readonly VITE_PUSH_ENABLED?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
