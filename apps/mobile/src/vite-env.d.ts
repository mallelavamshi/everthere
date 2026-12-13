/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_CLERK_PUBLISHABLE_KEY: string;
  /** API origin as seen from the device, e.g. http://10.0.2.2:8787 on the Android emulator. */
  readonly VITE_API_BASE?: string;
  /** '0' hides "Try the demo" (production build); unset: shown. */
  readonly VITE_DEMO_ENABLED?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
