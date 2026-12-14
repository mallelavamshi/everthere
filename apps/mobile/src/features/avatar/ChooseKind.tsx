import type { ReactNode } from 'react';
import clsx from 'clsx';
import { Step } from '../onboarding/Step';

export type SetupKind = 'video' | 'photo';

export interface ChooseKindProps {
  onChoose: (kind: SetupKind) => void;
  onBack?: () => void;
  childName?: string;
  /** Shown above the cards (what the child calls the parent). */
  before?: ReactNode;
  /** Both cards wait until this is true. */
  ready?: boolean;
}

const CARDS: { kind: SetupKind; emoji: string; title: string; tag?: string; points: string[]; tone: string }[] = [
  {
    kind: 'video',
    emoji: '🎥',
    title: 'Record a video',
    tag: 'Best',
    points: ['About 2 minutes', 'Moves like you', 'Your real voice', 'Sharpest lip-sync', 'Ready in a few hours'],
    tone: 'bg-sun',
  },
  {
    kind: 'photo',
    emoji: '📸',
    title: 'Use a photo',
    points: ['About 3 minutes', 'Ready the same day', 'Lip-sync is softer'],
    tone: 'bg-lilac',
  },
];

/** Two cards side by side: record a video (best) or use a photo. Plain words only. */
export function ChooseKind({ onChoose, onBack, childName, before, ready = true }: ChooseKindProps) {
  return (
    <Step back={onBack} title="How shall we make your avatar?" sub={`This is who ${childName ?? 'your little one'} will see and hear.`}>
      {before}
      <div className="grid grid-cols-2 gap-3">
        {CARDS.map((c) => (
          <button
            key={c.kind}
            type="button"
            disabled={!ready}
            onClick={() => onChoose(c.kind)}
            className={clsx(
              'flex min-h-[220px] flex-col items-start gap-2 rounded-card border-2 border-ink p-4 text-left shadow-chunky transition-transform active:translate-y-[3px] active:shadow-none disabled:opacity-50',
              c.tone,
            )}
          >
            <span aria-hidden="true" className="text-[34px] leading-none">
              {c.emoji}
            </span>
            <span className="flex flex-wrap items-center gap-2 text-[18px] font-semibold leading-tight">
              {c.title}
              {c.tag ? <span className="rounded-full border-2 border-ink bg-white px-2 text-[12px] font-bold uppercase">{c.tag}</span> : null}
            </span>
            <ul className="flex flex-col gap-1 text-[14px] leading-snug">
              {c.points.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </button>
        ))}
      </div>
    </Step>
  );
}
