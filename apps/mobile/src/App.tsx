import { useEffect } from 'react';
import { ClerkProvider } from '@clerk/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import { App as CapApp } from '@capacitor/app';
import { MotionRoot, Toaster } from './ui';
import { initKeyboard, useBackButton } from './lib/native';
import { queryClient, wireQueryFocus } from './lib/queries';
import { ClerkAuthOpsProvider } from './features/onboarding/clerkOps';
import { AppRoutes } from './router';
import { readInstallReferrerToken } from './features/invite/installReferrer';
import { captureInviteLink, notMeBrowserUrl } from './features/invite/pendingInvite';
import { ErrorBoundary } from './shell/ErrorBoundary';
import { OfflineBanner } from './shell/OfflineBanner';
import { PlatformShell } from './features/platform/Banner';

/** Native wiring that needs the router: hardware back, keyboard, app resume -> query focus. */
function NativeBridge() {
  useBackButton('/');
  // A daycare's emailed link opens the app (App Link): keep its token for after sign-in. The link is never logged.
  useEffect(() => {
    let off: (() => void) | null = null;
    let cancelled = false;
    void Promise.resolve(
      CapApp.addListener('appUrlOpen', (e) => {
        void captureInviteLink(e.url).then((taken) => {
          // A "not meant for me" link is for the browser, never an invite to take.
          const page = taken ? null : notMeBrowserUrl(e.url);
          if (page) window.open(page, '_blank');
        });
      }),
    )
      .then((h) => {
        if (cancelled) void h.remove();
        else off = () => void h.remove();
      })
      .catch(() => {});
    // First launch after a Play install from an invite link: the store remembered the token.
    void readInstallReferrerToken();
    return () => {
      cancelled = true;
      off?.();
    };
  }, []);
  useEffect(() => {
    const offKeyboard = initKeyboard();
    const offFocus = wireQueryFocus();
    return () => {
      offKeyboard();
      offFocus();
    };
  }, []);
  return null;
}

export function App() {
  return (
    <MotionRoot>
      <ErrorBoundary>
        <ClerkProvider publishableKey={import.meta.env.VITE_CLERK_PUBLISHABLE_KEY} afterSignOutUrl="/onboarding">
          <QueryClientProvider client={queryClient}>
            <BrowserRouter>
              <NativeBridge />
              <ClerkAuthOpsProvider>
                <PlatformShell>
                  <AppRoutes />
                </PlatformShell>
              </ClerkAuthOpsProvider>
            </BrowserRouter>
            <OfflineBanner />
          </QueryClientProvider>
        </ClerkProvider>
      </ErrorBoundary>
      <Toaster />
    </MotionRoot>
  );
}
