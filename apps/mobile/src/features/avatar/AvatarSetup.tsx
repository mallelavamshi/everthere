import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AvatarView, Voice } from '@everthere/shared';
import { ApiError, friendlyMessage } from '../../lib/api';
import { toNapsterFrame, loadBitmap } from '../../lib/image';
import { bindFlowAvatar, markFlowStart } from '../../lib/flowHistory';
import { haptics } from '../../lib/native';
import { qk, useAvatar, useChildren } from '../../lib/queries';
import { EmptyState, Field, Screen } from '../../ui';
import { useSession } from '../../shell/SessionContext';
import { changePhoto, changeVoice, createAvatar, fetchEthnicities, uploadMedia, type ConsentBody } from './avatarApi';
import { stockVoice } from './voices';
import { ChooseKind, type SetupKind } from './ChooseKind';
import { ConsentStep } from './ConsentStep';
import { PhotoStep } from './PhotoStep';
import { uploadInParts, type UploadPurpose, type UploadState } from './uploadInParts';
import { VideoRecorder } from './VideoRecorder';
import { VoiceRecorder } from './VoiceRecorder';
import { VoiceStep } from './VoiceStep';

/** What this run of the flow does. `new`: choose, then video + consent or photo + voice + consent. `photo`: retake (photo, consent). `voice`: just the voice. */
export type SetupIntent = 'new' | 'photo' | 'voice';

type Step = 'choose' | 'video' | 'photo' | 'voice' | 'record-voice' | 'consent';

const stepsFor = (intent: SetupIntent, kind: SetupKind | null): ('video' | 'photo' | 'voice' | 'consent')[] =>
  intent === 'photo' ? ['photo', 'consent'] : intent === 'voice' ? ['voice'] : kind === 'video' ? ['video', 'consent'] : ['photo', 'voice', 'consent'];

/** A recording on its way to the server; `state` lets a retry send only what is missing. */
interface Sent {
  blob: Blob;
  state: UploadState;
  key?: string;
}

const TITLES = ['Mom', 'Dad', 'Mommy', 'Daddy', 'Mama', 'Papa'];

/** The server writes plain messages for INVALID ("We need at least 90 seconds of you talking."): show those as they are. */
const messageFor = (e: unknown) => {
  if (!(e instanceof ApiError)) return friendlyMessage('INTERNAL');
  if (e.code !== 'INVALID') return friendlyMessage(e.code);
  // Schema failures arrive as "field.path: message": those are not for parents.
  return e.message && !/^[\w.[\]]+: /.test(e.message) ? e.message : "Something didn't look right. Please try again.";
};

/** Mounted at /parent/avatar/{setup|retake|voice}/*. Holds the choices while the parent moves between the steps. */
export function AvatarSetup({ intent }: { intent: SetupIntent }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const qc = useQueryClient();
  const { me } = useSession();
  const avatars = useAvatar();
  const children = useChildren();
  const [kind, setKind] = useState<SetupKind | null>(null);
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [video, setVideo] = useState<{ blob: Blob; still: Blob | null } | null>(null);
  const [voice, setVoice] = useState<Voice | null>(null);
  const [voiceTake, setVoiceTake] = useState<Blob | null>(null);
  const [fullName, setFullName] = useState('');
  const [sending, setSending] = useState<{ label: string; fraction: number } | null>(null);
  const [sendFailed, setSendFailed] = useState(false);
  const sent = useRef<{ video?: Sent; voice?: Sent }>({});
  const [parentTitle, setParentTitle] = useState('Mom');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const uploaded = useRef<{ photo: Blob; key: string } | null>(null);
  const submitted = useRef(false);
  // "Make a new avatar" (My Avatar, after a test call, or a twin's photo edit): the set-up runs over a live avatar,
  // which stays in use until the new one is approved. Kept for the whole flow (the steps' own navigations drop state).
  // Sticky: once seen it holds, even when the router reuses this screen between the set-up and retake routes.
  const location = useLocation();
  const remakeSeen = useRef(false);
  if ((location.state as { remake?: boolean } | null)?.remake) remakeSeen.current = true;
  const remake = remakeSeen.current;

  const base = useMemo(() => pathname.replace(/\/(choose|video|photo|voice|record-voice|consent)\/?$/, '').replace(/\/$/, ''), [pathname]);
  const steps = stepsFor(intent, kind);
  const needsLooks = intent === 'new' && (kind === 'video' || (kind === 'photo' && voiceTake !== null));
  const ethnicities = useQuery({ queryKey: ['avatars', 'ethnicities'], queryFn: ({ signal }) => fetchEthnicities(signal), enabled: needsLooks, staleTime: Infinity });
  const childName = children.data?.[0]?.name;
  const existing = avatars.data?.[0];
  const leave = intent === 'new' && !remake ? '/parent' : '/parent/avatar';
  const progress = (step: 'video' | 'photo' | 'voice' | 'consent') => (steps.length > 1 ? { total: steps.length, current: steps.indexOf(step) + 1 } : null);
  const go = (step: Step) => navigate(`${base}/${step}`);

  // Remember where the flow starts in the history, so approving can drop it again (device test M-8).
  useEffect(() => markFlowStart(), []);

  if (me.user.isDemo) {
    return (
      <Screen back={() => navigate(leave)}>
        <EmptyState asset="empty.resting" title="Look around, it's all yours" body={friendlyMessage('DEMO_READ_ONLY')} action={{ label: 'Back', onClick: () => navigate(leave) }} />
      </Screen>
    );
  }
  if (avatars.isPending) return <Screen />;
  // Editing needs something to edit; a new set-up over an existing avatar needs the parent's own "Make a new avatar".
  if (intent !== 'new' && !existing) return <Navigate to="/parent/avatar/setup" replace />;
  if (intent === 'new' && existing && existing.status !== 'failed' && !submitted.current && !remake) return <Navigate to="/parent/avatar" replace />;
  // A video or own-voice avatar is made from its own recordings: a new photo means a new avatar, and its cloned voice
  // is never swapped for a stock one.
  const twin = existing?.kind === 'video' || existing?.kind === 'photo_voice';
  if (intent === 'photo' && twin) return <Navigate to="/parent/avatar/setup" replace state={{ remake: true }} />;
  if (intent === 'voice' && twin) return <Navigate to="/parent/avatar" replace />;

  const afterSave = (a: AvatarView) => {
    submitted.current = true;
    bindFlowAvatar(a.id);
    haptics.success();
    void qc.invalidateQueries({ queryKey: qk.avatar() });
    navigate(a.status === 'ready' ? `/parent/avatar/test/${a.id}` : `/parent/avatar/creating/${a.id}`, { replace: true, state: { kind: a.kind } });
  };

  const run = async (job: () => Promise<AvatarView>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setSendFailed(false);
    try {
      afterSave(await job());
    } catch (e) {
      haptics.error();
      setError(messageFor(e));
    } finally {
      setBusy(false);
    }
  };

  /** Napster wants a 16:9 frame: build it, upload it once (a retry reuses the stored key), return the key. */
  const photoKey = async (p: Blob): Promise<string> => {
    if (uploaded.current?.photo === p) return uploaded.current.key;
    const bmp = await loadBitmap(p);
    try {
      const frame = await toNapsterFrame(bmp);
      const { key } = await uploadMedia(frame, 'avatar', 'avatar.jpg');
      uploaded.current = { photo: p, key };
      return key;
    } finally {
      if ('close' in bmp) bmp.close();
    }
  };

  /** Sends a recording once; a retry carries on from the parts that already went through. */
  const send = async (slot: 'video' | 'voice', blob: Blob, purpose: UploadPurpose, label: string): Promise<string> => {
    let entry = sent.current[slot];
    if (!entry || entry.blob !== blob) entry = sent.current[slot] = { blob, state: { parts: {} } };
    if (entry.key) return entry.key;
    setSending({ label, fraction: 0 });
    try {
      const type = blob.type || (slot === 'video' ? 'video/mp4' : 'audio/mp4');
      entry.key = await uploadInParts(blob, purpose, type, (fraction) => setSending({ label, fraction }), { state: entry.state });
      return entry.key;
    } catch (e) {
      setSendFailed(true);
      throw e;
    } finally {
      setSending(null);
    }
  };

  const titleField = (
    <div className="flex flex-col gap-2">
      <Field
        label={`What does ${childName ?? 'your little one'} call you?`}
        value={parentTitle}
        maxLength={20}
        autoCapitalize="words"
        onChange={(e) => setParentTitle(e.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        {TITLES.map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={parentTitle === t}
            onClick={() => setParentTitle(t)}
            className={`min-h-[44px] rounded-full border-2 border-ink px-4 text-[15px] font-medium ${parentTitle === t ? 'bg-sun' : 'bg-white'}`}
          >
            {t}
          </button>
        ))}
      </div>
    </div>
  );

  const toConsent = () => go('consent');
  const photoStep = (
    <PhotoStep
      childName={childName}
      steps={progress('photo')}
      onBack={() => navigate(intent === 'new' ? `${base}/choose` : leave, intent === 'new' ? { replace: true } : undefined)}
      onPhoto={(p) => {
        setPhoto(p);
        if (intent === 'new') go('voice');
        else toConsent();
      }}
    />
  );

  // A reload loses the recordings and photos (they only live in memory): start again from the beginning.
  const hasMedia = kind === 'video' ? video !== null : photo !== null && (voice !== null || voiceTake !== null);
  const consentReady = intent === 'new' ? hasMedia && kind !== null : photo !== null;

  return (
    <Routes>
      <Route index element={<Navigate to={intent === 'new' ? 'choose' : steps[0]!} replace />} />
      <Route
        path="choose"
        element={
          intent === 'new' ? (
            <ChooseKind
              childName={childName}
              before={titleField}
              ready={parentTitle.trim() !== ''}
              onBack={() => navigate(leave)}
              onChoose={(k) => {
                setKind(k);
                go(k);
              }}
            />
          ) : (
            <Navigate to={base} replace />
          )
        }
      />
      <Route
        path="video"
        element={
          intent !== 'new' ? (
            <Navigate to={base} replace />
          ) : (
            <VideoRecorder
              fullName={fullName}
              onFullNameChange={setFullName}
              childName={childName}
              onBack={() => navigate(`${base}/choose`, { replace: true })}
              onUsePhoto={() => {
                setKind('photo');
                go('photo');
              }}
              onDone={(blob, still) => {
                setVideo({ blob, still });
                toConsent();
              }}
            />
          )
        }
      />
      <Route path="photo" element={photoStep} />
      <Route
        path="voice"
        element={
          intent === 'voice' ? (
            <VoiceStep
              value={voice ?? stockVoice(existing?.voiceId) ?? null}
              onChange={setVoice}
              steps={null}
              busy={busy}
              error={error}
              ctaLabel="Save this voice"
              onBack={() => navigate(leave)}
              onNext={() => {
                const v = voice ?? stockVoice(existing?.voiceId);
                if (existing && v) void run(() => changeVoice(existing.id, v));
              }}
            />
          ) : (
            <VoiceStep
              value={voice}
              onChange={(v) => {
                setVoice(v);
                setVoiceTake(null);
              }}
              steps={progress('voice')}
              onRecord={() => go('record-voice')}
              onBack={() => go('photo')}
              onNext={toConsent}
            />
          )
        }
      />
      <Route
        path="record-voice"
        element={
          <VoiceRecorder
            childName={childName}
            onBack={() => go('voice')}
            onPickVoice={() => go('voice')}
            onDone={(blob) => {
              setVoiceTake(blob);
              setVoice(null);
              toConsent();
            }}
          />
        }
      />
      <Route
        path="consent"
        element={
          !consentReady ? (
            <Navigate to={`${base}/${intent === 'new' ? 'choose' : 'photo'}`} replace />
          ) : (
            <ConsentStep
              steps={progress('consent')}
              busy={busy}
              error={error}
              initialName={fullName}
              ctaLabel={sendFailed ? 'Retry' : intent === 'photo' ? 'Save my new photo ✨' : 'Create my avatar ✨'}
              onBack={() => go(steps[steps.length - 2]!)}
              blocked={intent === 'new' && parentTitle.trim() === ''}
              progress={sending}
              looks={needsLooks ? { ethnicities: ethnicities.data, failed: ethnicities.isError, onRetry: () => void ethnicities.refetch() } : undefined}
              onSubmit={({ consentName, gender, ethnicity }) =>
                void run(async () => {
                  const consent: ConsentBody = { consentName, consentAccepted: true };
                  if (intent === 'photo' && existing) return changePhoto(existing.id, await photoKey(photo!), consent);
                  const title = { parentTitle: parentTitle.trim() };
                  if (kind === 'video' && video && gender && ethnicity) {
                    const videoKey = await send('video', video.blob, 'avatar-video', 'Sending your video…');
                    // The still is only shown in the app: if it cannot be sent, the avatar is made without it.
                    const still = video.still ? await photoKey(video.still).catch(() => undefined) : undefined;
                    return createAvatar({ kind: 'video', videoKey, photoKey: still, gender, ethnicity, ...title, ...consent });
                  }
                  const pk = await photoKey(photo!);
                  if (voiceTake && gender && ethnicity) {
                    const voiceKey = await send('voice', voiceTake, 'avatar-voice', 'Sending your voice…');
                    return createAvatar({ kind: 'photo_voice', photoKey: pk, voiceKey, gender, ethnicity, ...title, ...consent });
                  }
                  return createAvatar({ kind: 'photo_stock', photoKey: pk, voiceId: voice!, ...title, ...consent });
                })
              }
            />
          )
        }
      />
      <Route path="*" element={<Navigate to={intent === 'new' ? 'choose' : steps[0]!} replace />} />
    </Routes>
  );
}
