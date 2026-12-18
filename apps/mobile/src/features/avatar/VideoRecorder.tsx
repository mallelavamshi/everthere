import { useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { Button, Field } from '../../ui';
import { Step } from '../onboarding/Step';
import { pickMime, VIDEO_BITS_PER_SECOND, VIDEO_MIMES } from './mediaSupport';
import { RecorderFrame, RecordRing } from './RecorderBits';
import { TELEPROMPTER_LINE_SECONDS, teleprompterLines } from './teleprompter';
import { useCamera } from './useCamera';
import { useMediaTake } from './useMediaTake';

export const VIDEO_MIN_S = 100;
export const VIDEO_MAX_S = 180;

export interface VideoRecorderProps {
  /** Said out loud at the start of the video, so it is asked for before recording. */
  fullName: string;
  onFullNameChange: (v: string) => void;
  childName?: string;
  /** The finished video, plus a still taken from the camera while recording (null if none could be taken). */
  onDone: (video: Blob, still: Blob | null) => void;
  /** The phone cannot record video, or the parent would rather use a photo. */
  onUsePhoto: () => void;
  onBack?: () => void;
}

const LIGHT = { dark: 'Move closer to a window', bright: 'Turn away from the window a little', good: 'Lovely light' } as const;

/** Full-screen live recorder: oval guide, light hint, scrolling prompts, a ring that fills, then watch back / record again / send. */
export function VideoRecorder({ fullName, onFullNameChange, childName, onDone, onUsePhoto, onBack }: VideoRecorderProps) {
  const mime = useMemo(() => pickMime(VIDEO_MIMES), []);
  const [phase, setPhase] = useState<'intro' | 'record'>('intro');
  const cam = useCamera(phase === 'record', { audio: true, size: { width: 1280, height: 720 } });
  const still = useRef<Blob | null>(null);
  const t = useMediaTake({ getStream: () => cam.streamRef.current, mime, min: VIDEO_MIN_S, max: VIDEO_MAX_S, videoBitsPerSecond: VIDEO_BITS_PER_SECOND });
  const lines = useMemo(() => teleprompterLines(fullName, childName), [fullName, childName]);

  const [takeUrl, setTakeUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!t.take) {
      setTakeUrl(null);
      return;
    }
    const url = URL.createObjectURL(t.take);
    setTakeUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [t.take]);

  // The camera is only needed while recording; the review screen lets it go.
  useEffect(() => {
    if (t.take) setPhase('intro');
  }, [t.take]);

  if (!mime) {
    return (
      <Step back={onBack} title="Let's use a photo" sub="This phone can't record a video here. Please use a photo instead." footer={<Button size="lg" fullWidth onClick={onUsePhoto}>Use a photo</Button>} />
    );
  }

  // ---- watch back ---------------------------------------------------------------------------------------------
  if (t.take) {
    return (
      <Step
        back={onBack}
        title="Happy with it?"
        sub="Watch it back. If you're happy, send it."
        footer={
          <div className="flex flex-col gap-3">
            <Button size="lg" fullWidth haptic onClick={() => onDone(t.take!, still.current)}>
              Send
            </Button>
            <Button
              variant="white"
              fullWidth
              onClick={() => {
                still.current = null;
                t.clear();
                setPhase('record');
              }}
            >
              Record again
            </Button>
          </div>
        }
      >
        <div className="mx-auto aspect-[9/16] max-h-[60vh] overflow-hidden rounded-[24px] border-[3px] border-ink bg-ink shadow-chunky">
          {takeUrl ? <video src={takeUrl} controls playsInline aria-label="Your video" className="h-full w-full object-cover" /> : null}
        </div>
      </Step>
    );
  }

  // ---- before recording ---------------------------------------------------------------------------------------
  if (phase === 'intro') {
    return (
      <Step
        back={onBack}
        title="Let's record your video"
        sub={`Chat to the camera for about 2 minutes. We'll show you what to say to ${childName ?? 'your little one'}, so there's nothing to memorise.`}
        footer={
          <Button size="lg" fullWidth haptic disabled={fullName.trim() === ''} onClick={() => setPhase('record')}>
            I'm ready
          </Button>
        }
      >
        {t.interrupted ? (
          <p role="alert" className="rounded-card border-2 border-coral bg-flag px-4 py-2 text-[14px] font-medium">
            The recording stopped early. Let's try again.
          </p>
        ) : null}
        <Field
          label="Your full legal name"
          autoComplete="name"
          autoCapitalize="words"
          value={fullName}
          onChange={(e) => onFullNameChange(e.target.value)}
          hint="You'll say it out loud at the start, so it's part of the video."
        />
        <ul className="flex flex-col gap-2 text-[15px] leading-snug">
          <li>☀️ Sit facing a window or a lamp</li>
          <li>📏 Hold the phone at eye level, or prop it up</li>
          <li>🤫 Find somewhere quiet</li>
        </ul>
      </Step>
    );
  }

  // ---- live ---------------------------------------------------------------------------------------------------
  const idx = Math.min(lines.length - 1, Math.floor(t.elapsed / TELEPROMPTER_LINE_SECONDS));
  const shown = t.recording ? lines.slice(idx, idx + 3) : [lines[0]!];
  const unavailable = cam.status === 'unavailable';
  return (
    <RecorderFrame onBack={t.recording ? undefined : () => setPhase('intro')}>
      <div className="relative min-h-0 flex-1 overflow-hidden bg-black">
        <video
          ref={cam.videoRef}
          playsInline
          muted
          autoPlay
          aria-label="Live camera"
          className={clsx('h-full w-full object-cover transition-opacity duration-300 -scale-x-100', cam.status === 'live' ? 'opacity-100' : 'opacity-0')}
        />
        {cam.status === 'starting' ? <p className="absolute inset-0 grid place-items-center text-[15px] text-white/80">Waking up the camera… 📷</p> : null}
        {unavailable ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 px-8 text-center">
            <p className="text-[17px] font-semibold">We couldn't open the camera.</p>
            <p className="text-[14px] text-white/80">Please check that EverThere is allowed to use the camera and microphone, then try again.</p>
            <Button onClick={onUsePhoto}>Use a photo instead</Button>
          </div>
        ) : null}
        <svg viewBox="0 0 100 133" aria-hidden="true" className="pointer-events-none absolute inset-x-[16%] top-[14%] h-[56%] w-[68%] text-sun">
          <ellipse cx="50" cy="60" rx="34" ry="46" fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray="4 3" strokeLinecap="round" />
        </svg>
        {cam.lighting ? (
          <span role="status" className={clsx('absolute right-3 top-[calc(var(--et-safe-top)+12px)] rounded-full border-2 border-ink px-3 py-1 text-[13px] font-medium text-ink', cam.lighting === 'good' ? 'bg-sun' : 'bg-coral')}>
            {LIGHT[cam.lighting]}
          </span>
        ) : null}
        <div aria-live="off" className="absolute inset-x-0 bottom-0 flex flex-col gap-2 bg-gradient-to-t from-black/85 via-black/60 to-transparent px-5 pb-4 pt-10 text-center">
          {shown.map((l, i) => (
            <p key={`${idx}-${i}`} className={clsx('leading-snug', i === 0 ? 'text-[22px] font-semibold' : 'text-[16px] text-white/70')}>
              {l}
            </p>
          ))}
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-center gap-2 px-4 py-4">
        <RecordRing
          elapsed={t.elapsed}
          min={VIDEO_MIN_S}
          max={VIDEO_MAX_S}
          recording={t.recording}
          canStop={t.canStop}
          ready={cam.status === 'live'}
          onStart={() => {
            still.current = null;
            void cam.capture().then((b) => {
              if (b) still.current = b;
            });
            t.start();
          }}
          onStop={t.stop}
        />
        {t.interrupted ? <p role="alert" className="text-[13px] text-white/80">The recording stopped early. Tap to try again.</p> : null}
      </div>
    </RecorderFrame>
  );
}
