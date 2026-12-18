import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../ui';
import { Step } from '../onboarding/Step';
import { pickMime, VOICE_MIMES } from './mediaSupport';
import { RecorderFrame, RecordRing } from './RecorderBits';
import { useAppAway } from './useAppAway';
import { useMediaTake } from './useMediaTake';

export const VOICE_MIN_S = 60;
export const VOICE_MAX_S = 300;

export interface VoiceRecorderProps {
  childName?: string;
  onDone: (voice: Blob) => void;
  /** This phone can't record, or the parent changed their mind. */
  onPickVoice: () => void;
  onBack?: () => void;
}

const scriptFor = (c: string) => [
  `Hello ${c}! It's me. I'm talking to you from my heart today.`,
  `I love you more than all the stars in the sky. Every day I think about you, and it makes me smile.`,
  `Do you remember the funny things we do together? The giggles, the cuddles, the stories before bed? Those are my favourite things in the whole world.`,
  `If you ever feel a little sad or scared, take a deep breath and remember that I'm always with you. You are brave, you are kind, and you are so loved.`,
  `Now let's think of something happy together. Maybe a sunny day, a big splash in a puddle, or your favourite snack.`,
  `Tell me about your day. What made you laugh? What did you see? I can't wait to hear all about it.`,
  `Goodnight, sweet ${c}. Sleep tight, and dream of all the wonderful things we'll do together tomorrow.`,
];

/** Reads a short script aloud for a minute or more; the voice becomes the avatar's own. */
export function VoiceRecorder({ childName, onDone, onPickVoice, onBack }: VoiceRecorderProps) {
  const mime = useMemo(() => pickMime(VOICE_MIMES), []);
  const [status, setStatus] = useState<'starting' | 'live' | 'unavailable'>('starting');
  const streamRef = useRef<MediaStream | null>(null);
  const away = useAppAway();
  const t = useMediaTake({ getStream: () => streamRef.current, mime, min: VOICE_MIN_S, max: VOICE_MAX_S });
  const [url, setUrl] = useState<string | null>(null);
  const reviewing = t.take !== null;
  const wantMic = mime !== null && !reviewing && !away;

  useEffect(() => {
    if (!wantMic) return;
    let live = true;
    setStatus('starting');
    void (async () => {
      try {
        const md = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
        if (!md?.getUserMedia) throw new Error('No microphone here');
        const stream = await md.getUserMedia({ audio: true });
        if (!live) {
          stream.getTracks().forEach((x) => x.stop());
          return;
        }
        streamRef.current = stream;
        setStatus('live');
      } catch {
        if (live) setStatus('unavailable');
      }
    })();
    return () => {
      live = false;
      streamRef.current?.getTracks().forEach((x) => x.stop());
      streamRef.current = null;
    };
  }, [wantMic]);

  useEffect(() => {
    if (!t.take) {
      setUrl(null);
      return;
    }
    const u = URL.createObjectURL(t.take);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [t.take]);

  const c = childName ?? 'my little one';

  if (!mime || status === 'unavailable') {
    return (
      <Step
        back={onBack}
        title="Let's pick a voice"
        sub={mime ? "We couldn't open the microphone. Please check that EverThere is allowed to use it, or pick a voice instead." : "This phone can't record your voice here. Please pick a voice instead."}
        footer={
          <Button size="lg" fullWidth onClick={onPickVoice}>
            Pick a voice
          </Button>
        }
      />
    );
  }

  if (t.take) {
    return (
      <Step
        back={onBack}
        title="Listen back"
        sub="Does that sound like you?"
        footer={
          <div className="flex flex-col gap-3">
            <Button size="lg" fullWidth haptic onClick={() => onDone(t.take!)}>
              Use this voice
            </Button>
            <Button variant="white" fullWidth onClick={t.clear}>
              Record again
            </Button>
          </div>
        }
      >
        {url ? <audio src={url} controls aria-label="Your voice" className="w-full" /> : null}
      </Step>
    );
  }

  return (
    <RecorderFrame onBack={t.recording ? undefined : onBack}>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 pb-4 pt-[calc(var(--et-safe-top)+64px)]">
        <h1 className="text-[24px] font-semibold leading-tight">Read this out loud</h1>
        <p className="text-[15px] text-white/80">Use your normal, warm voice, in a quiet spot. Take your time, and keep going for at least a minute.</p>
        <div className="flex flex-col gap-3 rounded-card bg-white/10 p-4 text-[18px] leading-relaxed">
          {scriptFor(c).map((l) => (
            <p key={l}>{l}</p>
          ))}
        </div>
        {t.interrupted ? <p role="alert" className="text-[14px] text-sun">The recording stopped early. Tap to try again.</p> : null}
      </div>
      <div className="flex shrink-0 justify-center px-4 py-4">
        <RecordRing elapsed={t.elapsed} min={VOICE_MIN_S} max={VOICE_MAX_S} recording={t.recording} canStop={t.canStop} ready={status === 'live'} onStart={() => void t.start()} onStop={t.stop} />
      </div>
    </RecorderFrame>
  );
}
