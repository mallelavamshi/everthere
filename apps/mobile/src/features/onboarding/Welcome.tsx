import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion as fm } from 'framer-motion';
import { Button, Illustration, Screen } from '../../ui';
import { motion } from '../../theme/motion';
import { TryDemoSheet } from './TryDemoSheet';
import { StepHeading, useOnbPath } from './Step';
import { Capacitor } from '@capacitor/core';
import { ContactButton } from '../../shell/ContactButton';

/**
 * The contact pill shows on the hosted web app opened directly (a phone browser, or ?frame=0). Not in the Android or
 * iOS app, and not inside the desktop phone frame, whose outer page already has one.
 */
export function showContact(native = Capacitor.isNativePlatform(), isTop = window.self === window.top): boolean {
  return !native && isTop;
}

/**
 * Welcome: two doors (parent / daycare), "Join here" for invite codes, and the demo. Signed-in people with no role
 * yet land here too (their doors skip the sign-up and go straight to the profile steps).
 */
export interface WelcomeAccount {
  email: string;
  onSignOut: () => Promise<unknown> | void;
}

export function Welcome({ signedIn = false, account }: { signedIn?: boolean; account?: WelcomeAccount }) {
  const navigate = useNavigate();
  const p = useOnbPath();
  const [demo, setDemo] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const door = (d: 'parent' | 'daycare') => navigate(signedIn ? p(`/${d}/start`) : p(`/signup?door=${d}`));

  return (
    <Screen
      bg="sunGradient"
      footer={
        <div className="flex flex-col">
          {signedIn || import.meta.env.VITE_DEMO_ENABLED === '0' ? null : (
            // The demo comes first, with a finger pointing at it: a visitor (a judge) who skips the instructions
            // should land in the ready-made demo, not in a sign-up form.
            <div className="mb-4 flex flex-col items-center" data-testid="demo-cta">
              <div className="mb-1.5 flex items-center gap-1.5 text-[15px] font-semibold text-ink">
                <fm.span
                  aria-hidden="true"
                  data-testid="demo-pointer"
                  className="inline-block text-[26px] leading-none"
                  animate={{ y: [0, 6, 0] }}
                  transition={{ duration: 1.1, repeat: Infinity, ease: 'easeInOut' }}
                >
                  👇
                </fm.span>
                Start here, no sign-up needed
              </div>
              <Button size="lg" fullWidth variant="coral" haptic onClick={() => setDemo(true)} style={{ minHeight: 64 }}>
                <span className="text-[20px] font-bold">✨ Try the demo</span>
              </Button>
              <div className="mt-4 flex w-full items-center gap-3 text-[13px] text-mutedText" aria-hidden="true">
                <span className="h-px flex-1 bg-ink/15" />
                or set up your own
                <span className="h-px flex-1 bg-ink/15" />
              </div>
            </div>
          )}
          <Button size={signedIn ? 'lg' : 'md'} fullWidth variant="sun" haptic onClick={() => door('parent')}>
            {"👩‍👧  I'm a parent"}
          </Button>
          <div className="h-3" />
          <Button size={signedIn ? 'lg' : 'md'} fullWidth variant="white" haptic onClick={() => door('daycare')}>
            {"🏫  I'm a daycare"}
          </Button>
          <div className="mt-2 flex flex-col items-center">
            <button
              type="button"
              onClick={() => navigate(p('/join'))}
              className="min-h-[44px] rounded-btn px-3 text-[15px] text-mutedText"
            >
              Got an invite code? <b className="font-semibold text-danger underline decoration-coral decoration-2 underline-offset-4">Join here</b>
            </button>
            {account ? (
              // A signed-in person with no role yet (wrong account, abandoned set-up) must never be stuck here.
              <p className="flex min-h-[44px] max-w-full items-center gap-1 px-3 text-[13px] text-mutedText">
                <span className="truncate">Signed in as {account.email}</span>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  disabled={signingOut}
                  onClick={async () => {
                    setSigningOut(true);
                    try {
                      await account.onSignOut();
                    } finally {
                      setSigningOut(false);
                    }
                  }}
                  className="min-h-[44px] shrink-0 rounded-btn px-1 font-semibold text-ink underline underline-offset-4 disabled:opacity-50"
                >
                  Sign out
                </button>
              </p>
            ) : null}
          </div>
        </div>
      }
    >
      {/* The content block is centred in the space above the buttons; the hero takes whatever that space has to give,
          between a small floor on short phones and a crop-safe cap on tall ones (global.css .welcome-*, task 26c). */}
      <fm.div {...motion.page} className="welcome-body mx-auto flex min-h-full w-full max-w-[440px] flex-col items-center justify-center text-center">
        <div className="shrink-0 pt-1 text-[19px] font-bold text-ink">
          <span aria-hidden="true">💛 </span>EverThere
        </div>
        <fm.div
          animate={{ y: [0, -7, 0] }}
          transition={{ duration: 4.2, repeat: Infinity, ease: 'easeInOut' }}
          className="welcome-hero mt-5"
          data-testid="welcome-hero"
        >
          <Illustration asset="onboarding.hero" size={440} priority fill />
        </fm.div>
        <StepHeading className="mt-5 shrink-0 text-[30px] [@media(min-height:860px)]:text-[34px]">
          Be there,{' '}
          <br />
          {"even when you can't."}
        </StepHeading>
        <p className="mx-4 mt-3 shrink-0 text-[16px] leading-snug text-mutedText [@media(min-height:860px)]:text-[17px]">
          Your face, your voice, your words — comforting your little one whenever they need you.
        </p>
      </fm.div>
      {showContact() ? <ContactButton compact align="right" className="fixed right-3 top-[calc(var(--et-safe-top)+8px)]" /> : null}
      {signedIn ? null : <TryDemoSheet open={demo} onClose={() => setDemo(false)} />}
    </Screen>
  );
}
