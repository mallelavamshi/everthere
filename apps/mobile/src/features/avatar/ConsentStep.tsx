import { useId, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { TWIN_GENDERS, type TwinGender } from '@everthere/shared';
import { Button, Field, Illustration } from '../../ui';
import { Step } from '../onboarding/Step';

/** Spec section 7 wording. Do not paraphrase: this is what the parent agrees to. */
export const CONSENT_COPY =
  'I confirm this avatar is an AI version of me, and I consent to my likeness and voice being used to comfort my child through EverThere. I can delete it anytime.';

const GENDER_LABEL: Record<TwinGender, string> = { male: 'Male', female: 'Female', nonBinary: 'Non-binary' };
const titleCase = (s: string) => s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());

/** Asked when the avatar is made from the parent's own video or voice. `ethnicities` is undefined while it loads. */
export interface LooksProps {
  ethnicities: string[] | undefined;
  failed?: boolean;
  onRetry?: () => void;
}

export interface ConsentSubmit {
  consentName: string;
  gender?: TwinGender;
  ethnicity?: string;
}

function Pick({ label, value, onChange, children, disabled }: { label: string; value: string; onChange: (v: string) => void; children: ReactNode; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-semibold uppercase tracking-[0.06em] text-mutedText">
        {label}
      </label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-[52px] w-full rounded-seg border-2 border-ink/80 bg-white px-4 text-[16px] text-ink focus:border-ink focus:outline-none focus:shadow-focus disabled:opacity-60"
      >
        <option value="">Choose…</option>
        {children}
      </select>
    </div>
  );
}

export interface ConsentStepProps {
  onSubmit: (v: ConsentSubmit) => void;
  onBack?: () => void;
  steps?: { total: number; current: number } | null;
  busy?: boolean;
  error?: string | null;
  initialName?: string;
  ctaLabel?: string;
  /** Extra fields shown above the legal name (e.g. what the child calls the parent). */
  before?: ReactNode;
  /** Extra gating from the parent screen (e.g. a missing title). */
  blocked?: boolean;
  /** Gender and ethnicity, with the line "This helps the avatar look like you". */
  looks?: LooksProps;
  /** Shown while a recording is on its way, e.g. "Sending your video…". */
  progress?: { label: string; fraction: number } | null;
}

/** Full legal name (trimmed, non-empty) plus the checkbox. Nothing is sent until both are done. */
export function ConsentStep({ onSubmit, onBack, steps = { total: 3, current: 3 }, busy, error, initialName = '', ctaLabel = 'Create my avatar ✨', before, blocked, looks, progress }: ConsentStepProps) {
  const [name, setName] = useState(initialName);
  const [gender, setGender] = useState('');
  const [ethnicity, setEthnicity] = useState('');
  const [agreed, setAgreed] = useState(false);
  const trimmed = name.trim();
  const ready = trimmed !== '' && agreed && !blocked && (!looks || (gender !== '' && ethnicity !== ''));

  return (
    <Step
      steps={steps ?? undefined}
      back={onBack}
      hero={<Illustration asset="onboarding.avatarConsent" size={96} priority />}
      title="One last thing"
      sub="Your face and voice are yours. We need your OK to use them."
      footer={
        <div className="flex flex-col gap-2">
          {error ? (
            <p role="alert" className="rounded-card border-2 border-coral bg-flag px-4 py-2 text-[14px] font-medium">
              🫣 {error}
            </p>
          ) : null}
          {progress ? (
            <div className="flex flex-col gap-1">
              <p className="text-[14px] font-medium">{progress.label}</p>
              <div
                role="progressbar"
                aria-label={progress.label}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(progress.fraction * 100)}
                className="h-3 overflow-hidden rounded-full border-2 border-ink bg-white"
              >
                <div className="h-full bg-coral transition-[width] duration-300" style={{ width: `${Math.round(progress.fraction * 100)}%` }} />
              </div>
            </div>
          ) : null}
          <Button
            size="lg"
            fullWidth
            haptic
            disabled={!ready}
            loading={busy}
            onClick={() => onSubmit({ consentName: trimmed, ...(looks ? { gender: gender as TwinGender, ethnicity } : {}) })}
          >
            {ctaLabel}
          </Button>
        </div>
      }
    >
      {before}
      <Field
        label="Your full legal name"
        autoComplete="name"
        autoCapitalize="words"
        value={name}
        onChange={(e) => setName(e.target.value)}
        hint="Exactly as it appears on your ID."
      />
      {looks ? (
        <div className="flex flex-col gap-3">
          <Pick label="Gender" value={gender} onChange={setGender}>
            {TWIN_GENDERS.map((g) => (
              <option key={g} value={g}>
                {GENDER_LABEL[g]}
              </option>
            ))}
          </Pick>
          <Pick label="Ethnicity" value={ethnicity} onChange={setEthnicity} disabled={looks.ethnicities === undefined}>
            {(looks.ethnicities ?? []).map((e) => (
              <option key={e} value={e}>
                {titleCase(e)}
              </option>
            ))}
          </Pick>
          <p className="text-[13px] text-mutedText">This helps the avatar look like you</p>
          {looks.failed ? (
            <p role="alert" className="text-[13px] font-medium">
              We couldn't load that list.{' '}
              <button type="button" className="underline" onClick={looks.onRetry}>
                Try again
              </button>
            </p>
          ) : null}
        </div>
      ) : null}
      <label className="flex cursor-pointer items-start gap-3 rounded-card bg-lilac px-4 py-4">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="peer sr-only" />
        <span
          aria-hidden="true"
          className={clsx(
            'mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg border-2 border-ink text-[18px] font-bold peer-focus-visible:shadow-focus',
            agreed ? 'bg-sun' : 'bg-white',
          )}
        >
          {agreed ? '✓' : ''}
        </span>
        <span className="text-[15px] leading-snug">{CONSENT_COPY}</span>
      </label>
    </Step>
  );
}
