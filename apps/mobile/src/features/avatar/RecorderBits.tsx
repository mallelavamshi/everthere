import type { ReactNode } from 'react';
import { clock } from './mediaSupport';

/** The big round button with a ring around it that fills as the recording goes on. */
export function RecordRing({
  elapsed,
  max,
  min,
  recording,
  canStop,
  ready,
  onStart,
  onStop,
}: {
  elapsed: number;
  max: number;
  min: number;
  recording: boolean;
  canStop: boolean;
  ready: boolean;
  onStart: () => void;
  onStop: () => void;
}) {
  const R = 44;
  const C = 2 * Math.PI * R;
  const fill = Math.min(1, elapsed / max);
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="relative h-[104px] w-[104px]">
        <svg viewBox="0 0 100 100" aria-hidden="true" className="absolute inset-0 -rotate-90">
          <circle cx="50" cy="50" r={R} fill="none" stroke="currentColor" className="text-white/30" strokeWidth="6" />
          <circle cx="50" cy="50" r={R} fill="none" stroke="currentColor" className={canStop ? 'text-mintD' : 'text-sun'} strokeWidth="6" strokeLinecap="round" strokeDasharray={C} strokeDashoffset={C * (1 - fill)} />
        </svg>
        {recording ? (
          <button
            type="button"
            aria-label="Stop"
            disabled={!canStop}
            onClick={onStop}
            className="absolute inset-[14px] grid place-items-center rounded-full border-4 border-white bg-coral text-[13px] font-bold text-white transition-opacity disabled:opacity-40"
          >
            <span aria-hidden="true" className="h-6 w-6 rounded-md bg-white" />
          </button>
        ) : (
          <button
            type="button"
            aria-label="Start recording"
            disabled={!ready}
            onClick={onStart}
            className="absolute inset-[14px] grid place-items-center rounded-full border-4 border-white bg-coral disabled:opacity-40"
          >
            <span aria-hidden="true" className="h-5 w-5 rounded-full bg-white" />
          </button>
        )}
      </div>
      <p aria-live="polite" className="text-[14px] font-medium text-white">
        {recording ? (canStop ? `${clock(elapsed)} · You can stop any time` : `${clock(elapsed)} · Keep going, ${clock(min - elapsed)} to go`) : 'Tap to start'}
      </p>
    </div>
  );
}

/** A full-screen dark frame for the recorders. */
export function RecorderFrame({ children, onBack }: { children: ReactNode; onBack?: () => void }) {
  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-ink text-white" style={{ paddingTop: 'var(--et-safe-top)', paddingBottom: 'var(--et-safe-bottom)' }}>
      {onBack ? (
        <button type="button" aria-label="Back" onClick={onBack} className="absolute left-3 top-[calc(var(--et-safe-top)+12px)] z-10 grid h-11 w-11 place-items-center rounded-full bg-white/20 text-[22px]">
          <span aria-hidden="true">←</span>
        </button>
      ) : null}
      {children}
    </div>
  );
}
