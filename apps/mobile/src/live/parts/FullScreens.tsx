import type { ReactNode } from 'react';
import { appPlatform } from '../../lib/platform';
import { Button, EmptyState } from '../../ui';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BuyMinutesSheet } from '../../features/billing/BuyMinutesSheet';
import { billingEnabled } from '../../features/billing/billingApi';
import { errorView } from '../errorViews';

/** Covers the live screen (the SDK's container stays mounted underneath; React never removes its DOM). */
export function FullScreen({ children }: { children: ReactNode }) {
  return (
    <div className="absolute inset-0 z-40 flex flex-col items-center justify-center overflow-y-auto bg-cream px-4 pb-safe pt-safe">
      <div className="w-full max-w-[460px]">{children}</div>
    </div>
  );
}

/** What a parent can do about a plan problem: start a plan, or add minutes. Only rendered for those two failures. */
function PlanAction({ code }: { code: 'NO_SUBSCRIPTION' | 'OUT_OF_MINUTES' }) {
  const navigate = useNavigate();
  const [sheet, setSheet] = useState(code === 'OUT_OF_MINUTES');
  if (code === 'NO_SUBSCRIPTION') {
    return billingEnabled() ? <Button onClick={() => navigate('/parent/paywall')}>See plans</Button> : null;
  }
  return (
    <>
      <Button onClick={() => setSheet(true)}>Buy 60 minutes</Button>
      <BuyMinutesSheet open={sheet} onClose={() => setSheet(false)} />
    </>
  );
}

export function LiveError({
  code,
  message,
  mode,
  audience,
  childName,
  parentTitle,
  onRetry,
  onBack,
}: {
  code?: string;
  message?: string;
  mode: 'test' | 'child';
  /** Who is calling: a parent can fix a plan problem here; a nanny (or a classroom tablet) can only ask. */
  audience?: 'parent' | 'nanny';
  childName?: string;
  parentTitle: string;
  onRetry: () => void;
  onBack: () => void;
}) {
  const who = audience ?? (mode === 'test' ? 'parent' : 'nanny');
  const v = errorView(code, { mode, childName, parentTitle, platform: appPlatform(), message, audience: who });
  const planCode = code === 'NO_SUBSCRIPTION' || code === 'OUT_OF_MINUTES' ? code : null;
  return (
    <div className="flex flex-col items-center">
      <EmptyState asset={v.asset} title={v.title} body={v.body} action={v.retry ? { label: 'Try again', onClick: onRetry } : undefined} />
      {planCode && who === 'parent' ? <PlanAction code={planCode} /> : null}
      <Button variant="ghost" onClick={onBack}>
        Go back
      </Button>
    </div>
  );
}

export function EndCard({ reason, mode, parentTitle, onContinue }: { reason?: string; mode: 'test' | 'child'; parentTitle: string; onContinue: () => void }) {
  return (
    <EmptyState
      asset="moment.feltBetter"
      size={200}
      title={reason === 'max' ? 'Time for a hug break 💛' : mode === 'test' ? 'Test call finished' : 'Bye-bye for now 💛'}
      body={
        reason === 'max'
          ? `${parentTitle} sends the biggest squeeze. Let's take a little break and play.`
          : mode === 'test'
            ? `That is how ${parentTitle}'s avatar will feel to your little one.`
            : `${parentTitle} loves you to the moon and back.`
      }
      action={{ label: 'Continue', onClick: onContinue }}
    />
  );
}
