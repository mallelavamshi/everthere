import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AvatarView, MeResponse } from '@everthere/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PhotoStep } from '../src/features/avatar/PhotoStep';
import { VoiceStep } from '../src/features/avatar/VoiceStep';
import { ConsentStep, CONSENT_COPY } from '../src/features/avatar/ConsentStep';
import { Creating } from '../src/features/avatar/Creating';
import { TestAndApprove } from '../src/features/avatar/TestAndApprove';
import { bindFlowAvatar, clearFlow, markFlowStart } from '../src/lib/flowHistory';
import { MyAvatar } from '../src/features/avatar/MyAvatar';
import { AvatarSetup } from '../src/features/avatar/AvatarSetup';
import { ChooseKind } from '../src/features/avatar/ChooseKind';
import { VideoRecorder, VIDEO_MIN_S, VIDEO_MAX_S } from '../src/features/avatar/VideoRecorder';
import { VoiceRecorder } from '../src/features/avatar/VoiceRecorder';
import { consentLine, teleprompterLines } from '../src/features/avatar/teleprompter';
import { uploadInParts, PART_SIZE } from '../src/features/avatar/uploadInParts';
import { VOICES } from '@everthere/shared';
import { SessionProvider } from '../src/shell/SessionContext';
import { setTokenGetter } from '../src/lib/api';
import { installCanvas, fakeBitmap } from './canvasMock';

const cam = vi.hoisted(() => ({
  getPhoto: vi.fn(async () => ({ webPath: 'blob:picked' })),
  pickImages: vi.fn(async () => ({ photos: [{ webPath: 'blob:gallery' }] })),
}));
vi.mock('@capacitor/camera', () => ({
  Camera: cam,
  CameraResultType: { Uri: 'uri' },
  CameraSource: { Camera: 'CAMERA', Photos: 'PHOTOS' },
  CameraDirection: { Front: 'FRONT', Rear: 'REAR' },
}));

vi.mock('@clerk/react', () => ({ useClerk: () => ({ signOut: async () => {} }), useAuth: () => ({ getToken: async () => 't' }) }));

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const avatar = (over: Partial<AvatarView> = {}): AvatarView => ({
  id: 'av1', kind: 'photo_stock', status: 'approved', voiceId: 'coral', photoKey: 'avatar/u/1.jpg', photoUrl: 'https://m/1.jpg', parentTitle: 'Mom',
  consentName: 'Sarah Lee', consentAt: 1, approvedAt: 2, createdAt: 1, hasAgent: true, ...over,
});
const me = (isDemo = false): MeResponse => ({
  user: { id: 'u1', name: 'Sarah Lee', email: 's@x.com', isDemo },
  roles: { parent: true, adminOrgs: [], teacherOrgs: [], homeCaregiverFamilies: [] },
});
const child = { id: 'c1', name: 'Mia', photoKey: null, birthday: '2022-01-01', timezone: 'America/New_York' };

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname}</output>;
}
function Shell({ children, at = '/', state, isDemo = false }: { children: React.ReactNode; at?: string; state?: unknown; isDemo?: boolean }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[{ pathname: at, state }]}>
        <SessionProvider me={me(isDemo)}>
          {children}
          <Where />
        </SessionProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => setTokenGetter(null));
afterEach(() => {
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---- camera ------------------------------------------------------------------------------------------------------

function fakeStream() {
  const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }];
  return { stream: { getTracks: () => tracks } as unknown as MediaStream, tracks };
}
function stubCamera(getUserMedia: () => Promise<MediaStream>) {
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn(getUserMedia) } });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
}

describe('PhotoStep camera', () => {
  it('stops every media track on unmount', async () => {
    const { stream, tracks } = fakeStream();
    stubCamera(async () => stream);
    const { unmount } = render(<PhotoStep onPhoto={() => {}} />);
    await waitFor(() => expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalled());
    await screen.findByRole('button', { name: 'Take photo' });
    unmount();
    for (const t of tracks) expect(t.stop).toHaveBeenCalled();
  });

  it('stops tracks that arrive after the screen was already left', async () => {
    const { stream, tracks } = fakeStream();
    let resolve!: (s: MediaStream) => void;
    stubCamera(() => new Promise<MediaStream>((r) => (resolve = r)));
    const { unmount } = render(<PhotoStep onPhoto={() => {}} />);
    unmount();
    await act(async () => resolve(stream));
    for (const t of tracks) expect(t.stop).toHaveBeenCalled();
  });

  it('releases the camera while the preview shows, and "Use this" hands the photo on', async () => {
    const { stream, tracks } = fakeStream();
    stubCamera(async () => stream);
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, get: () => 640 });
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { configurable: true, get: () => 480 });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: () => {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }) } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(new Blob(['x'], { type: 'image/jpeg' })));
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:preview', revokeObjectURL: () => {} }));
    const onPhoto = vi.fn();
    const user = userEvent.setup();
    render(<PhotoStep onPhoto={onPhoto} />);
    await user.click(await screen.findByRole('button', { name: 'Take photo' }));
    await screen.findByRole('button', { name: 'Use this' });
    for (const t of tracks) expect(t.stop).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Use this' }));
    expect(onPhoto).toHaveBeenCalledWith(expect.any(Blob));
  });

  it('falls back to the system camera when getUserMedia throws', async () => {
    stubCamera(async () => {
      throw new DOMException('denied', 'NotAllowedError');
    });
    vi.stubGlobal('fetch', vi.fn(async () => ({ blob: async () => new Blob(['x'], { type: 'image/jpeg' }) })));
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:preview', revokeObjectURL: () => {} }));
    const user = userEvent.setup();
    render(<PhotoStep onPhoto={() => {}} />);
    await user.click(await screen.findByRole('button', { name: 'Open the camera' }));
    expect(cam.getPhoto).toHaveBeenCalledWith(expect.objectContaining({ source: 'CAMERA' }));
    await screen.findByRole('button', { name: 'Use this' });
  });

  it('has no gallery option, live or in the fallback', async () => {
    const { stream } = fakeStream();
    stubCamera(async () => stream);
    const { unmount } = render(<PhotoStep onPhoto={() => {}} />);
    await screen.findByRole('button', { name: 'Take photo' });
    expect(screen.queryByRole('button', { name: /your photos|gallery/i })).toBeNull();
    unmount();
    stubCamera(async () => {
      throw new DOMException('denied', 'NotAllowedError');
    });
    render(<PhotoStep onPhoto={() => {}} />);
    await screen.findByRole('button', { name: 'Open the camera' });
    expect(screen.queryByRole('button', { name: /your photos|gallery/i })).toBeNull();
    expect(cam.pickImages).not.toHaveBeenCalled();
  });

  it('shows a live lighting chip that updates every 500ms', async () => {
    const { stream } = fakeStream();
    stubCamera(async () => stream);
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, get: () => 640 });
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { configurable: true, get: () => 480 });
    let level = 20;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: () => {},
      getImageData: () => ({ data: Uint8ClampedArray.from([level, level, level, 255]) }),
    } as never);
    render(<PhotoStep onPhoto={() => {}} />);
    await screen.findByRole('button', { name: 'Take photo' });
    expect(await screen.findByText(/a bit dark/i, undefined, { timeout: 2000 })).toBeInTheDocument();
    level = 140;
    expect(await screen.findByText(/great light/i, undefined, { timeout: 2000 })).toBeInTheDocument();
  });
});

// ---- voices ------------------------------------------------------------------------------------------------------

describe('VoiceStep', () => {
  it('lists all ten voices with their descriptors and the test-call line', () => {
    render(<VoiceStep value={null} onChange={() => {}} onNext={() => {}} clips={{}} />);
    expect(screen.getAllByRole('radio')).toHaveLength(VOICES.length);
    expect(screen.getByText('Warm & steady')).toBeInTheDocument();
    expect(screen.getByText('Deep & cozy')).toBeInTheDocument();
    expect(screen.getByText(/You'll hear it in your test call/)).toBeInTheDocument();
    expect(screen.queryByText(/coming soon/i)).toBeNull();
  });

  it('offers "Record my voice" or "Pick a voice" first when recording is available', async () => {
    const onRecord = vi.fn();
    const user = userEvent.setup();
    render(<VoiceStep value={null} onChange={() => {}} onNext={() => {}} onRecord={onRecord} clips={{}} />);
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: /Record my voice/ }));
    expect(onRecord).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: /Pick a voice/ }));
    expect(screen.getAllByRole('radio')).toHaveLength(VOICES.length);
  });

  it('has no play buttons when no preview clip exists', () => {
    render(<VoiceStep value={null} onChange={() => {}} onNext={() => {}} clips={{}} />);
    expect(screen.queryByRole('button', { name: /play/i })).toBeNull();
  });

  it('shows a play button only for the voices that have a clip', () => {
    render(<VoiceStep value={null} onChange={() => {}} onNext={() => {}} clips={{ coral: '/c.m4a', cedar: '/d.m4a' }} />);
    expect(screen.getAllByRole('button', { name: /^Play/ })).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Play Coral' })).toBeInTheDocument();
  });

  it('keeps Continue off until a voice is picked', async () => {
    const onNext = vi.fn();
    const onChange = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<VoiceStep value={null} onChange={onChange} onNext={onNext} clips={{}} />);
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: /Echo/ }));
    expect(onChange).toHaveBeenCalledWith('echo');
    rerender(<VoiceStep value="echo" onChange={onChange} onNext={onNext} clips={{}} />);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onNext).toHaveBeenCalled();
  });
});

// ---- consent -----------------------------------------------------------------------------------------------------

describe('ConsentStep', () => {
  it('uses the exact consent wording', () => {
    expect(CONSENT_COPY).toBe(
      'I confirm this avatar is an AI version of me, and I consent to my likeness and voice being used to comfort my child through EverThere. I can delete it anytime.',
    );
  });

  it('needs a non-empty trimmed name AND the checkbox before the button works', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<ConsentStep onSubmit={onSubmit} />);
    const go = screen.getByRole('button', { name: /Create my avatar/ });
    expect(go).toBeDisabled();
    await user.type(screen.getByLabelText(/full legal name/i), '   ');
    await user.click(screen.getByRole('checkbox'));
    expect(go).toBeDisabled();
    await user.type(screen.getByLabelText(/full legal name/i), '  Sarah Lee  ');
    expect(go).toBeEnabled();
    await user.click(go);
    expect(onSubmit).toHaveBeenCalledWith({ consentName: 'Sarah Lee' });
  });
});

// ---- creating ----------------------------------------------------------------------------------------------------

describe('Creating', () => {
  const fetchSeq = (statuses: string[]) => {
    let i = 0;
    const f = vi.fn(async () => json(avatar({ status: statuses[Math.min(i++, statuses.length - 1)]! })));
    vi.stubGlobal('fetch', f);
    return f;
  };

  it('polls every 4s, then hands over when ready', async () => {
    vi.useFakeTimers();
    const f = fetchSeq(['creating', 'creating', 'ready']);
    const onReady = vi.fn();
    render(<Creating avatarId="av1" onReady={onReady} onRetake={() => {}} />);
    await act(async () => vi.advanceTimersByTimeAsync(10));
    expect(f).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(f).toHaveBeenCalledTimes(2);
    expect(onReady).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(f).toHaveBeenCalledTimes(3);
    expect(onReady).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(20000));
    expect(f).toHaveBeenCalledTimes(3);
  });

  it('stops polling on unmount', async () => {
    vi.useFakeTimers();
    const f = fetchSeq(['creating']);
    const { unmount } = render(<Creating avatarId="av1" onReady={() => {}} onRetake={() => {}} />);
    await act(async () => vi.advanceTimersByTimeAsync(4100));
    const calls = f.mock.calls.length;
    expect(calls).toBeGreaterThanOrEqual(2);
    unmount();
    await act(async () => vi.advanceTimersByTimeAsync(30000));
    expect(f).toHaveBeenCalledTimes(calls);
  });

  it('rotates playful lines every 3 seconds', async () => {
    vi.useFakeTimers();
    fetchSeq(['creating']);
    render(<Creating avatarId="av1" onReady={() => {}} onRetake={() => {}} />);
    const first = screen.getByTestId('creating-line').textContent;
    await act(async () => vi.advanceTimersByTimeAsync(3100));
    expect(screen.getByTestId('creating-line').textContent).not.toBe(first);
  });

  it('on failure shows a friendly retry that offers a new photo', async () => {
    fetchSeq(['failed']);
    const onRetake = vi.fn();
    const user = userEvent.setup();
    render(<Creating avatarId="av1" onReady={() => {}} onRetake={onRetake} />);
    await user.click(await screen.findByRole('button', { name: /Retake my photo/ }));
    expect(onRetake).toHaveBeenCalled();
  });
});

// ---- test & approve ----------------------------------------------------------------------------------------------

describe('TestAndApprove', () => {
  it('after the test call asks how it felt, and Approve calls the API', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push(`${init?.method ?? 'GET'} ${url}`);
        if (String(url).endsWith('/approve')) return json(avatar({ status: 'approved' }));
        return json(avatar({ status: 'ready' }));
      }),
    );
    const user = userEvent.setup();
    render(
      <Shell at="/t" state={{ endedSessionId: 's1' }}>
        <Routes>
          <Route path="/t" element={<TestAndApprove avatarId="av1" />} />
        </Routes>
      </Shell>,
    );
    expect(await screen.findByText('How did that feel?')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Approve my avatar/ }));
    await waitFor(() => expect(calls.some((c) => c.startsWith('POST') && c.endsWith('/avatars/av1/approve'))).toBe(true));
    expect(await screen.findByText(/approved/i)).toBeInTheDocument();
  });

  it('after approving, Back home rewinds the set-up flow out of the history (device test M-8)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => json(avatar({ status: String(url).endsWith('/approve') ? 'approved' : 'ready' }))),
    );
    let idx = 4;
    vi.spyOn(window.history, 'state', 'get').mockImplementation(() => ({ idx }));
    const go = vi.spyOn(window.history, 'go').mockImplementation(() => {});
    markFlowStart(); // setup/photo at idx 4
    bindFlowAvatar('av1');
    idx = 7;
    try {
      const user = userEvent.setup();
      render(
        <Shell at="/t" state={{ endedSessionId: 's1' }}>
          <Routes>
            <Route path="/t" element={<TestAndApprove avatarId="av1" />} />
          </Routes>
        </Shell>,
      );
      await user.click(await screen.findByRole('button', { name: /Approve my avatar/ }));
      await user.click(await screen.findByRole('button', { name: 'Back home' }));
      expect(go).toHaveBeenCalledWith(-4);
    } finally {
      vi.restoreAllMocks();
      clearFlow();
    }
  });

  it('before the call, offers to start one (navigating to the live test route with the avatar)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(avatar({ status: 'ready' }))));
    const user = userEvent.setup();
    function Live() {
      const l = useLocation();
      return <output data-testid="live">{JSON.stringify(l.state)}</output>;
    }
    render(
      <Shell at="/t">
        <Routes>
          <Route path="/t" element={<TestAndApprove avatarId="av1" />} />
          <Route path="/live/test" element={<Live />} />
        </Routes>
      </Shell>,
    );
    await user.click(await screen.findByRole('button', { name: /Start test call/ }));
    const st = JSON.parse((await screen.findByTestId('live')).textContent!);
    expect(st).toMatchObject({ avatarId: 'av1', parentTitle: 'Mom', returnTo: '/t' });
  });
});

// ---- my avatar + edits -------------------------------------------------------------------------------------------

describe('MyAvatar', () => {
  const stubApi = (a: AvatarView[]) => vi.stubGlobal('fetch', vi.fn(async () => json(a)));

  it('shows status, photo, voice and warns before an edit', async () => {
    stubApi([avatar()]);
    const user = userEvent.setup();
    render(
      <Shell at="/parent/avatar">
        <Routes>
          <Route path="/parent/avatar" element={<MyAvatar />} />
          <Route path="/parent/avatar/retake/*" element={<span>retake flow</span>} />
        </Routes>
      </Shell>,
    );
    expect(await screen.findByText(/Coral/)).toBeInTheDocument();
    expect(screen.getByText('Bright & cheerful')).toBeInTheDocument();
    expect(screen.getByText(/approved/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Change photo/ }));
    expect(screen.getByText(/Changing this means you'll test and approve again\./)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Continue/ }));
    expect(await screen.findByText('retake flow')).toBeInTheDocument();
  });

  it("labels a digital twin's own cloned voice instead of showing its raw id", async () => {
    stubApi([avatar({ voiceId: 'custom:5edcdc24-1ebc-487c-b631-4ac6275aebf1', consentName: 'Vamshi Krishna (self: ...)' })]);
    render(
      <Shell at="/parent/avatar" isDemo>
        <Routes>
          <Route path="/parent/avatar" element={<MyAvatar />} />
        </Routes>
      </Shell>,
    );
    expect(await screen.findByText('Your own voice ✨')).toBeInTheDocument();
    expect(screen.getByText('Cloned from your own recording')).toBeInTheDocument();
    expect(screen.queryByText(/custom:/)).toBeNull();
    expect(screen.queryByText(/AI-generated/)).toBeNull();
  });

  it('hides the edit actions for a demo account', async () => {
    stubApi([avatar()]);
    render(
      <Shell at="/parent/avatar" isDemo>
        <Routes>
          <Route path="/parent/avatar" element={<MyAvatar />} />
        </Routes>
      </Shell>,
    );
    await screen.findByText(/Coral/);
    expect(await screen.findByText(/demo account/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Change photo/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Change voice/ })).toBeNull();
  });

  it('invites the parent to create an avatar when there is none', async () => {
    stubApi([]);
    render(
      <Shell at="/parent/avatar">
        <Routes>
          <Route path="/parent/avatar" element={<MyAvatar />} />
        </Routes>
      </Shell>,
    );
    expect(await screen.findByRole('button', { name: /Create your avatar/ })).toBeInTheDocument();
  });
});

describe('AvatarSetup', () => {
  /** A fetch that records requests; bodies of multipart uploads are summarised as FormData. */
  function stubFlow(patchResult: AvatarView | Response, status = 200) {
    const reqs: { method: string; url: string; body: unknown }[] = [];
    vi.stubGlobal('createImageBitmap', vi.fn(async () => fakeBitmap(3024, 4032)));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
        reqs.push({ method: init?.method ?? 'GET', url: String(url), body });
        if (String(url) === 'blob:picked') return ({ blob: async () => new Blob(['x'], { type: 'image/jpeg' }) });
        if (String(url).includes('/media')) return json({ key: 'avatar/u1/new.jpg', url: 'https://m/new.jpg' });
        if (String(url).includes('/children')) return json({ children: [child] });
        if (String(url).includes('/avatars/mine')) return json([avatar({ status: 'approved' })]);
        if (patchResult instanceof Response) return patchResult;
        return json(patchResult, status);
      }),
    );
    return reqs;
  }

  async function reachConsent(user: ReturnType<typeof userEvent.setup>) {
    // Stub the photo through the gallery picker (the camera is unavailable in jsdom).
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:preview', revokeObjectURL: () => {} }));
    await user.click(await screen.findByRole('button', { name: 'Open the camera' })); // jsdom has no camera: the fallback layout
    await user.click(await screen.findByRole('button', { name: 'Use this' }));
  }

  it('a photo change sends the new key together with consentName and consentAccepted', async () => {
    const rig = installCanvas();
    const reqs = stubFlow(avatar({ status: 'creating' }));
    const user = userEvent.setup();
    render(
      <Shell at="/parent/avatar/retake">
        <Routes>
          <Route path="/parent/avatar/retake/*" element={<AvatarSetup intent="photo" />} />
          <Route path="/parent/avatar/creating/:id" element={<span>creating screen</span>} />
        </Routes>
      </Shell>,
    );
    await reachConsent(user);
    await user.type(await screen.findByLabelText(/full legal name/i), 'Sarah Lee');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: /Create my avatar|Save my new photo/ }));
    await screen.findByText('creating screen');
    const patch = reqs.find((r) => r.method === 'PATCH')!;
    expect(patch.url).toMatch(/\/avatars\/av1$/);
    expect(patch.body).toEqual({ photoKey: 'avatar/u1/new.jpg', consentName: 'Sarah Lee', consentAccepted: true });
    const up = reqs.find((r) => r.url.includes('/media'))!;
    expect((up.body as FormData).get('purpose')).toBe('avatar');
    rig.restore();
  });

  it('shows the friendly DEMO_READ_ONLY copy when the server refuses', async () => {
    const rig = installCanvas();
    const reqs = stubFlow(json({ error: { code: 'DEMO_READ_ONLY', message: 'x' } }, 403));
    void reqs;
    const user = userEvent.setup();
    render(
      <Shell at="/parent/avatar/retake">
        <Routes>
          <Route path="/parent/avatar/retake/*" element={<AvatarSetup intent="photo" />} />
        </Routes>
      </Shell>,
    );
    await reachConsent(user);
    await user.type(await screen.findByLabelText(/full legal name/i), 'Sarah Lee');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: /Create my avatar|Save my new photo/ }));
    expect(await screen.findByText(/demo account, so changes are switched off/)).toBeInTheDocument();
    rig.restore();
  });

  it('blocks the setup screens for a demo account up front', async () => {
    stubFlow(avatar());
    render(
      <Shell at="/parent/avatar/setup" isDemo>
        <Routes>
          <Route path="/parent/avatar/setup/*" element={<AvatarSetup intent="new" />} />
        </Routes>
      </Shell>,
    );
    expect(await screen.findByText(/demo account, so changes are switched off/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open the camera' })).toBeNull();
  });
});

void fireEvent;

// ---- backgrounding -----------------------------------------------------------------------------------------------

function setVisibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('backgrounding', () => {
  afterEach(() => setVisibility('visible'));

  it('the camera lets go when the app is backgrounded and comes back on resume', async () => {
    const first = fakeStream();
    const second = fakeStream();
    const streams = [first, second];
    stubCamera(async () => streams.shift()!.stream);
    render(<PhotoStep onPhoto={() => {}} />);
    await screen.findByRole('button', { name: 'Take photo' });
    act(() => setVisibility('hidden'));
    for (const t of first.tracks) expect(t.stop).toHaveBeenCalled();
    act(() => setVisibility('visible'));
    await waitFor(() => expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(2));
  });

  it('does not restart the camera on resume while the preview is showing', async () => {
    const { stream } = fakeStream();
    stubCamera(async () => stream);
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, get: () => 640 });
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { configurable: true, get: () => 480 });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: () => {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }) } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(new Blob(['x'], { type: 'image/jpeg' })));
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:preview', revokeObjectURL: () => {} }));
    const user = userEvent.setup();
    render(<PhotoStep onPhoto={() => {}} />);
    await user.click(await screen.findByRole('button', { name: 'Take photo' }));
    await screen.findByRole('button', { name: 'Use this' });
    act(() => setVisibility('hidden'));
    act(() => setVisibility('visible'));
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('the creating poll pauses in the background and resumes with an immediate check', async () => {
    vi.useFakeTimers();
    const f = vi.fn(async () => json(avatar({ status: 'creating' })));
    vi.stubGlobal('fetch', f);
    render(<Creating avatarId="av1" onReady={() => {}} onRetake={() => {}} />);
    await act(async () => vi.advanceTimersByTimeAsync(10));
    expect(f).toHaveBeenCalledTimes(1);
    act(() => setVisibility('hidden'));
    await act(async () => vi.advanceTimersByTimeAsync(30000));
    expect(f).toHaveBeenCalledTimes(1);
    act(() => setVisibility('visible'));
    await act(async () => vi.advanceTimersByTimeAsync(10));
    expect(f).toHaveBeenCalledTimes(2);
  });
});

describe('Creating ceiling', () => {
  it('after 35 minutes of "creating" shows the friendly retry', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(async () => json(avatar({ status: 'creating' }))));
    render(<Creating avatarId="av1" onReady={() => {}} onRetake={() => {}} />);
    await act(async () => vi.advanceTimersByTimeAsync(34 * 60_000));
    expect(screen.queryByRole('button', { name: /Retake my photo/ })).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(2 * 60_000));
    expect(screen.getByRole('button', { name: /Retake my photo/ })).toBeInTheDocument();
  });
});


// ---- video / voice setup (task 15) ---------------------------------------------------------------------------------

class FakeRecorder {
  static instances: FakeRecorder[] = [];
  static isTypeSupported = vi.fn((t: string) => t === 'video/mp4;codecs=avc1.42E01E,mp4a.40.2' || t === 'audio/mp4');
  state = 'inactive';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(
    public stream: unknown,
    public opts: { mimeType?: string; videoBitsPerSecond?: number },
  ) {
    FakeRecorder.instances.push(this);
  }
  start = vi.fn(() => {
    this.state = 'recording';
  });
  stop = vi.fn(() => {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['frames'], { type: this.opts.mimeType }) });
    this.onstop?.();
  });
}

function stubRecording() {
  FakeRecorder.instances = [];
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  const { stream, tracks } = fakeStream();
  stubCamera(async () => stream);
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:take', revokeObjectURL: () => {} }));
  return { stream, tracks };
}

const text = (c: HTMLElement) => c.textContent ?? '';

describe('ChooseKind', () => {
  it('shows both cards in plain words and never the product codenames', async () => {
    const onChoose = vi.fn();
    const user = userEvent.setup();
    const { container } = render(<ChooseKind childName="Mia" onChoose={onChoose} />);
    expect(screen.getByRole('button', { name: /Record a video/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Use a photo/ })).toBeInTheDocument();
    expect(text(container)).not.toMatch(/NV1|NV2|twin|upload|MP4/i);
    await user.click(screen.getByRole('button', { name: /Record a video/ }));
    expect(onChoose).toHaveBeenCalledWith('video');
    await user.click(screen.getByRole('button', { name: /Use a photo/ }));
    expect(onChoose).toHaveBeenCalledWith('photo');
  });
});

describe('teleprompter', () => {
  it("opens with the consent line carrying the parent's full name, then prompts for the child", () => {
    const lines = teleprompterLines('Sarah Lee', 'Mia');
    expect(lines[0]).toBe("Hi, I'm Sarah Lee. I agree to EverThere making my avatar and voice for my children.");
    expect(consentLine('  Sarah Lee ')).toBe(lines[0]);
    expect(lines.length).toBeGreaterThanOrEqual(12);
    expect(lines.slice(1).some((l) => l.includes('Mia'))).toBe(true);
    expect(lines.join(' ')).not.toMatch(/\b(she|her|he|his)\b/i);
    expect(teleprompterLines('Sarah Lee').join(' ')).toContain('your little one');
  });
});

describe('VideoRecorder', () => {
  const setup = (over: Partial<React.ComponentProps<typeof VideoRecorder>> = {}) => {
    const onDone = vi.fn();
    const r = render(<VideoRecorder fullName="Sarah Lee" onFullNameChange={() => {}} childName="Mia" onDone={onDone} onUsePhoto={() => {}} {...over} />);
    return { onDone, ...r };
  };

  it('keeps Stop disabled before 100s and stops itself at 180s', async () => {
    stubRecording();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    expect([VIDEO_MIN_S, VIDEO_MAX_S]).toEqual([100, 180]);
    const { onDone } = setup();
    fireEvent.click(screen.getByRole('button', { name: /I'm ready/ }));
    await act(async () => vi.advanceTimersByTimeAsync(50));
    const start = screen.getByRole('button', { name: 'Start recording' });
    expect(start).toBeEnabled();
    fireEvent.click(start);
    const rec = FakeRecorder.instances[0]!;
    expect(rec.opts).toMatchObject({ mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', videoBitsPerSecond: 2_500_000 });
    expect(screen.getByText(/Hi, I'm Sarah Lee/)).toBeInTheDocument();
    await act(async () => vi.advanceTimersByTimeAsync(99_000));
    expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled();
    await act(async () => vi.advanceTimersByTimeAsync(1_500));
    expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled();
    expect(rec.stop).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(80_000));
    expect(rec.stop).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Record again' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onDone).toHaveBeenCalledWith(expect.any(Blob), null);
  });

  it('says so, in plain words, when this phone cannot record video', () => {
    stubRecording();
    FakeRecorder.isTypeSupported.mockReturnValue(false);
    const onUsePhoto = vi.fn();
    const { container } = setup({ onUsePhoto });
    expect(screen.getByText("This phone can't record a video here. Please use a photo instead.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Use a photo/ }));
    expect(onUsePhoto).toHaveBeenCalled();
    expect(text(container)).not.toMatch(/MP4|upload/i);
    FakeRecorder.isTypeSupported.mockImplementation((t: string) => t === 'video/mp4;codecs=avc1.42E01E,mp4a.40.2' || t === 'audio/mp4');
  });

  it('falls back to plain video/mp4 when the codec-specific type is not supported', async () => {
    stubRecording();
    FakeRecorder.isTypeSupported.mockImplementation((t: string) => t === 'video/mp4');
    setup();
    fireEvent.click(screen.getByRole('button', { name: /I'm ready/ }));
    const start = await screen.findByRole('button', { name: 'Start recording' });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    expect(FakeRecorder.instances[0]!.opts.mimeType).toBe('video/mp4');
    FakeRecorder.isTypeSupported.mockImplementation((t: string) => t === 'video/mp4;codecs=avc1.42E01E,mp4a.40.2' || t === 'audio/mp4');
  });
});

describe('VoiceRecorder', () => {
  it('keeps Stop disabled before 60s and offers the recording back after', async () => {
    stubRecording();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    const onDone = vi.fn();
    render(<VoiceRecorder childName="Mia" onDone={onDone} onPickVoice={() => {}} />);
    await act(async () => vi.advanceTimersByTimeAsync(50));
    const start = screen.getByRole('button', { name: 'Start recording' });
    expect(start).toBeEnabled();
    fireEvent.click(start);
    expect(FakeRecorder.instances[0]!.opts.mimeType).toBe('audio/mp4');
    await act(async () => vi.advanceTimersByTimeAsync(59_000));
    expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled();
    await act(async () => vi.advanceTimersByTimeAsync(1_500));
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    fireEvent.click(screen.getByRole('button', { name: /Use this voice/ }));
    expect(onDone).toHaveBeenCalledWith(expect.any(Blob));
  });
});

describe('uploadInParts', () => {
  function stubUploads(opts: { failPart?: { n: number; times: number } } = {}) {
    const calls: { method: string; url: string; size?: number; body?: unknown }[] = [];
    let fails = opts.failPart?.times ?? 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const u = String(url);
        const body = init?.body;
        calls.push({ method: init?.method ?? 'GET', url: u, size: body instanceof Blob ? body.size : undefined, body: typeof body === 'string' ? JSON.parse(body) : undefined });
        if (u.endsWith('/uploads')) return json({ uploadId: 'up1', key: 'avatar-video/u1/a.mp4' });
        const part = /\/parts\/(\d+)$/.exec(u);
        if (part) {
          if (Number(part[1]) === opts.failPart?.n && fails > 0) {
            fails -= 1;
            return json({ error: { code: 'INTERNAL', message: 'x' } }, 500);
          }
          return json({ etag: `e${part[1]}` });
        }
        if (u.endsWith('/complete')) return json({ key: 'avatar-video/u1/a.mp4', size: 1 });
        return json({}, 404);
      }),
    );
    return calls;
  }
  const big = () => new Blob([new Uint8Array(PART_SIZE * 2 + 100)], { type: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2' });

  it('uses fixed 8 MiB parts, strips codec params, and resolves with the key', async () => {
    expect(PART_SIZE).toBe(8 * 1024 * 1024);
    const calls = stubUploads();
    const seen: number[] = [];
    const key = await uploadInParts(big(), 'avatar-video', 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', (f) => seen.push(f));
    expect(key).toBe('avatar-video/u1/a.mp4');
    expect(calls[0]!.body).toEqual({ purpose: 'avatar-video', contentType: 'video/mp4' });
    const parts = calls.filter((c) => /\/parts\/\d+$/.test(c.url));
    expect(parts.map((p) => p.size)).toEqual([PART_SIZE, PART_SIZE, 100]);
    expect(calls.at(-1)!.body).toEqual({ parts: [{ n: 1, etag: 'e1' }, { n: 2, etag: 'e2' }, { n: 3, etag: 'e3' }] });
    expect(seen.at(-1)).toBe(1);
  });

  it('retries a failed part and still resolves with the key', async () => {
    const calls = stubUploads({ failPart: { n: 2, times: 2 } });
    const key = await uploadInParts(big(), 'avatar-video', 'video/mp4', () => {}, { retryDelayMs: 0 });
    expect(key).toBe('avatar-video/u1/a.mp4');
    expect(calls.filter((c) => c.url.endsWith('/parts/2'))).toHaveLength(3);
  });

  it('gives up after 3 retries, and a second call resumes without re-sending finished parts', async () => {
    const calls = stubUploads({ failPart: { n: 2, times: 4 } });
    const state = { parts: {} } as import('../src/features/avatar/uploadInParts').UploadState;
    const blob = big();
    await expect(uploadInParts(blob, 'avatar-video', 'video/mp4', () => {}, { state, retryDelayMs: 0 })).rejects.toBeDefined();
    expect(calls.filter((c) => c.url.endsWith('/parts/2'))).toHaveLength(4);
    expect(calls.filter((c) => c.url.endsWith('/parts/1'))).toHaveLength(1);
    const key = await uploadInParts(blob, 'avatar-video', 'video/mp4', () => {}, { state, retryDelayMs: 0 });
    expect(key).toBe('avatar-video/u1/a.mp4');
    expect(calls.filter((c) => c.url.endsWith('/parts/1'))).toHaveLength(1);
    expect(calls.filter((c) => c.url.endsWith('/uploads'))).toHaveLength(1);
  });
});

describe('ConsentStep looks', () => {
  it('asks gender and ethnicity for a video and sends them with the name', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    const { container } = render(<ConsentStep onSubmit={onSubmit} initialName="Sarah Lee" looks={{ ethnicities: ['asian', 'middle eastern'] }} />);
    expect(screen.getByText('This helps the avatar look like you')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Middle Eastern' })).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox'));
    const go = screen.getByRole('button', { name: /Create my avatar/ });
    expect(go).toBeDisabled();
    await user.selectOptions(screen.getByLabelText('Gender'), 'nonBinary');
    expect(screen.getByRole('option', { name: 'Non-binary' })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Ethnicity'), 'asian');
    expect(go).toBeEnabled();
    await user.click(go);
    expect(onSubmit).toHaveBeenCalledWith({ consentName: 'Sarah Lee', gender: 'nonBinary', ethnicity: 'asian' });
    expect(text(container)).not.toMatch(/twin/i);
  });

  it('does not ask for them when not needed, and shows send progress with the server message', () => {
    render(<ConsentStep onSubmit={() => {}} error="We need at least 90 seconds of you talking." progress={{ label: 'Sending your video…', fraction: 0.5 }} />);
    expect(screen.queryByLabelText('Gender')).toBeNull();
    expect(screen.getByRole('progressbar', { name: 'Sending your video…' })).toHaveAttribute('aria-valuenow', '50');
    expect(screen.getByText(/We need at least 90 seconds/)).toBeInTheDocument();
  });
});

describe('Creating copy', () => {
  it('tells a video maker it can take a few hours, and a photo maker a few minutes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(avatar({ status: 'creating' }))));
    const { unmount } = render(<Creating avatarId="av1" kind="video" onReady={() => {}} onRetake={() => {}} />);
    expect(screen.getByText("This can take up to a few hours. We'll let you know when it's ready.")).toBeInTheDocument();
    unmount();
    render(<Creating avatarId="av1" kind="photo_voice" onReady={() => {}} onRetake={() => {}} />);
    expect(screen.getByText('This takes a few minutes.')).toBeInTheDocument();
  });

  it('does not give up on a video after 35 minutes', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(async () => json(avatar({ kind: 'video', status: 'creating' }))));
    render(<Creating avatarId="av1" kind="video" onReady={() => {}} onRetake={() => {}} />);
    await act(async () => vi.advanceTimersByTimeAsync(60 * 60_000));
    expect(screen.queryByRole('button', { name: /again|Retake/ })).toBeNull();
  });
});

describe('AvatarSetup choose', () => {
  it('starts with what the child calls the parent and the two cards, then goes to the photo step', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => (String(url).includes('/children') ? json({ children: [child] }) : json([]))),
    );
    const user = userEvent.setup();
    render(
      <Shell at="/parent/avatar/setup">
        <Routes>
          <Route path="/parent/avatar/setup/*" element={<AvatarSetup intent="new" />} />
        </Routes>
      </Shell>,
    );
    expect(await screen.findByLabelText(/call you/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Record a video/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Use a photo/ }));
    expect(screen.getByTestId('where')).toHaveTextContent('/parent/avatar/setup/photo');
  });
});

describe('fix round 1', () => {
  it('reaches the consent step on the video path with the server shape for ethnicities', async () => {
    stubRecording();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const u = String(url);
        if (u.includes('/avatars/ethnicities')) return json({ ethnicities: ['asian', 'middle eastern'] });
        if (u.includes('/children')) return json({ children: [child] });
        return json([]);
      }),
    );
    render(
      <Shell at="/parent/avatar/setup">
        <Routes>
          <Route path="/parent/avatar/setup/*" element={<AvatarSetup intent="new" />} />
        </Routes>
      </Shell>,
    );
    for (let i = 0; i < 5; i++) await act(async () => vi.advanceTimersByTimeAsync(50));
    fireEvent.click(screen.getByRole('button', { name: /Record a video/ }));
    fireEvent.change(screen.getByLabelText(/full legal name/i), { target: { value: 'Sarah Lee' } });
    fireEvent.click(screen.getByRole('button', { name: /I'm ready/ }));
    await act(async () => vi.advanceTimersByTimeAsync(50));
    fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
    await act(async () => vi.advanceTimersByTimeAsync(101_000));
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(screen.getByRole('option', { name: 'Middle Eastern' })).toBeInTheDocument();
    expect(screen.getByLabelText('Ethnicity')).toBeEnabled();
  });

  it('a NOT_FOUND from the server resets the upload so the next retry starts fresh; other 4xx are not retried', async () => {
    let uploads = 0;
    let partCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const u = String(url);
        if (u.endsWith('/uploads')) return json({ uploadId: `up${++uploads}`, key: 'k' });
        if (/\/parts\/1$/.test(u)) {
          partCalls++;
          return uploads === 1 ? json({ error: { code: 'NOT_FOUND', message: 'gone' } }, 404) : json({ etag: 'e1' });
        }
        return json({ key: 'k', size: 1 });
      }),
    );
    const state = { parts: {} } as import('../src/features/avatar/uploadInParts').UploadState;
    const blob = new Blob(['x'], { type: 'audio/mp4' });
    await expect(uploadInParts(blob, 'avatar-voice', 'audio/mp4', () => {}, { state, retryDelayMs: 0 })).rejects.toBeDefined();
    expect(partCalls).toBe(1);
    expect(state.uploadId).toBeUndefined();
    await expect(uploadInParts(blob, 'avatar-voice', 'audio/mp4', () => {}, { state, retryDelayMs: 0 })).resolves.toBe('k');
    expect(uploads).toBe(2);

    partCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).endsWith('/uploads')) return json({ uploadId: 'u', key: 'k' });
        partCalls++;
        return json({ error: { code: 'INVALID', message: 'bad' } }, 400);
      }),
    );
    await expect(uploadInParts(blob, 'avatar-voice', 'audio/mp4', () => {}, { retryDelayMs: 0 })).rejects.toBeDefined();
    expect(partCalls).toBe(1);
  });

  it('a video opened via continuePath (no kind prop) polls slowly once the answer says video', async () => {
    vi.useFakeTimers();
    const f = vi.fn(async () => json(avatar({ kind: 'video', status: 'creating' })));
    vi.stubGlobal('fetch', f);
    render(<Creating avatarId="av1" onReady={() => {}} onRetake={() => {}} />);
    await act(async () => vi.advanceTimersByTimeAsync(10));
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(f).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(11_000));
    expect(f).toHaveBeenCalledTimes(2);
  });
});

// ---- final review I3: twins are remade, never edited; a photo avatar can be remade (e.g. as a video) ---------------

describe('making a new avatar (final review I3)', () => {
  const routes = (
    <Routes>
      <Route path="/parent/avatar" element={<MyAvatar />} />
      <Route path="/parent/avatar/setup/*" element={<span>setup flow</span>} />
      <Route path="/parent/avatar/retake/*" element={<span>retake flow</span>} />
      <Route path="/parent/avatar/voice/*" element={<span>voice flow</span>} />
    </Routes>
  );

  it('a video or own-voice avatar offers "Make a new avatar" instead of changing its photo or voice', async () => {
    for (const kind of ['video', 'photo_voice'] as const) {
      vi.stubGlobal('fetch', vi.fn(async () => json([avatar({ kind, voiceId: 'custom:abc' })])));
      const user = userEvent.setup();
      const r = render(<Shell at="/parent/avatar">{routes}</Shell>);
      await user.click(await screen.findByRole('button', { name: /Make a new avatar/ }));
      expect(screen.queryByRole('button', { name: /Change photo/ })).toBeNull();
      expect(screen.queryByRole('button', { name: /Change voice/ })).toBeNull();
      expect(screen.getByText(/Your current avatar keeps working until you approve the new one/)).toBeInTheDocument();
      expect(screen.getByText(/3 times a month/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /Continue/ }));
      expect(await screen.findByText('setup flow')).toBeInTheDocument();
      r.unmount();
    }
  });

  it('a photo avatar keeps its photo and voice changes, and can also be made again (say, as a video)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json([avatar()])));
    render(<Shell at="/parent/avatar">{routes}</Shell>);
    expect(await screen.findByRole('button', { name: /Change photo/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Change voice/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Make a new avatar/ })).toBeInTheDocument();
  });

  it('a failed own-voice avatar starts again from the beginning, never the photo retake', async () => {
    const { continuePath } = await import('../src/features/parent/CreateAvatarCard');
    expect(continuePath(avatar({ kind: 'photo_voice', status: 'failed' }))).toBe('/parent/avatar/setup');
    expect(continuePath(avatar({ kind: 'video', status: 'failed' }))).toBe('/parent/avatar/setup');
    expect(continuePath(avatar({ kind: 'photo_stock', status: 'failed' }))).toBe('/parent/avatar/retake');
  });

  it('after a test call, a twin offers "Make a new avatar", not retake photo / change voice', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(avatar({ kind: 'video', status: 'ready', voiceId: 'custom:abc' }))));
    render(
      <Shell at="/t" state={{ endedSessionId: 's1' }}>
        <Routes>
          <Route path="/t" element={<TestAndApprove avatarId="av1" />} />
        </Routes>
      </Shell>,
    );
    expect(await screen.findByText('How did that feel?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Make a new avatar/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Retake photo/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Change voice/ })).toBeNull();
  });

  it('the setup opens over a live avatar when the parent chose to make a new one; otherwise it goes to My Avatar', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).includes('/children') ? json({ children: [child] }) : json([avatar()]))));
    const r = render(
      <Shell at="/parent/avatar/setup" state={{ remake: true }}>
        <Routes>
          <Route path="/parent/avatar/setup/*" element={<AvatarSetup intent="new" />} />
          <Route path="/parent/avatar" element={<span>my avatar</span>} />
        </Routes>
      </Shell>,
    );
    expect(await screen.findByLabelText(/call you/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Record a video/ })).toBeInTheDocument();
    r.unmount();
    render(
      <Shell at="/parent/avatar/setup">
        <Routes>
          <Route path="/parent/avatar/setup/*" element={<AvatarSetup intent="new" />} />
          <Route path="/parent/avatar" element={<span>my avatar</span>} />
        </Routes>
      </Shell>,
    );
    expect(await screen.findByText('my avatar')).toBeInTheDocument();
  });

  it('editing a twin by address goes to a new avatar instead (photo) or back (voice)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).includes('/children') ? json({ children: [child] }) : json([avatar({ kind: 'video', voiceId: 'custom:abc' })]))));
    const r = render(
      <Shell at="/parent/avatar/voice">
        <Routes>
          <Route path="/parent/avatar/voice/*" element={<AvatarSetup intent="voice" />} />
          <Route path="/parent/avatar" element={<span>my avatar</span>} />
        </Routes>
      </Shell>,
    );
    expect(await screen.findByText('my avatar')).toBeInTheDocument();
    r.unmount();
    render(
      <Shell at="/parent/avatar/retake">
        <Routes>
          <Route path="/parent/avatar/retake/*" element={<AvatarSetup intent="photo" />} />
          <Route path="/parent/avatar/setup/*" element={<AvatarSetup intent="new" />} />
        </Routes>
      </Shell>,
    );
    expect(await screen.findByLabelText(/call you/i)).toBeInTheDocument();
  });

  it("a remake past the monthly limit shows the server's own words", async () => {
    const rig = installCanvas();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => fakeBitmap(3024, 4032)));
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:preview', revokeObjectURL: () => {} }));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const u = String(url);
        if (u.includes('/media')) return json({ key: 'avatar/u1/new.jpg', url: 'https://m/new.jpg' });
        if (u.includes('/children')) return json({ children: [child] });
        if (u.includes('/avatars/mine')) return json([avatar()]);
        if (u.endsWith('/avatars') && init?.method === 'POST') return json({ error: { code: 'INVALID', message: 'You can redo your avatar 3 times a month' } }, 400);
        return json({});
      }),
    );
    const user = userEvent.setup();
    render(
      <Shell at="/parent/avatar/setup" state={{ remake: true }}>
        <Routes>
          <Route path="/parent/avatar/setup/*" element={<AvatarSetup intent="new" />} />
        </Routes>
      </Shell>,
    );
    await user.click(await screen.findByRole('button', { name: /Use a photo/ }));
    await user.click(await screen.findByRole('button', { name: 'Open the camera' }));
    await user.click(await screen.findByRole('button', { name: 'Use this' }));
    await user.click(await screen.findByRole('button', { name: /Pick a voice/ }));
    await user.click(await screen.findByRole('radio', { name: /Coral/ }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(await screen.findByLabelText(/full legal name/i), 'Sarah Lee');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: /Create my avatar/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You can redo your avatar 3 times a month');
    rig.restore();
  });
});
