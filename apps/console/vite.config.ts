/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev: the console talks to `wrangler dev` of the API, whose owner routes are mounted at /owner-dev
// (only when DEV_ROUTES=1 and OWNER_DEV_EMAIL are set in apps/api/.dev.vars). In production the Worker forwards /owner-api instead.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/owner-api': {
        target: 'http://localhost:8787',
        rewrite: (p) => p.replace(/^\/owner-api/, '/owner-dev'),
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./test/setup.ts'],
    include: ['test/**/*.test.{ts,tsx}'],
    css: false,
  },
});
