import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { Capacitor } from '@capacitor/core';
import type { MeResponse } from '@everthere/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const plugin = vi.hoisted(() => ({ getReferrer: vi.fn() }));
vi.mock('@capacitor/core', async (orig) => {
  const actual = await orig<typeof import('@capacitor/core')>();
  return { ...actual, registerPlugin: (name: string, impl?: never) => (name === 'InstallReferrer' ? plugin : actual.registerPlugin(name, impl)) };
});
const appHandlers = vi.hoisted(() => ({ state: [] as ((e: unknown) => void)[] }));
vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async (name: string, cb: (e: unknown) => void) => {
      if (name === 'appStateChange') appHandlers.state.push(cb);
      return { remove: async () => { appHandlers.state = appHandlers.state.filter((h) => h !== cb); } };
    }),
    exitApp: vi.fn(),
  },
}));
const signOut = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@clerk/react', () => ({ useClerk: () => ({ signOut }) }));

import { forgetInviteAnswers, InviteBridge } from '../src/features/invite/InvitePrompt';
import { readInstallReferrerToken } from '../src/features/invite/installReferrer';
import { captureInviteLink, getPendingToken, notMeBrowserUrl, pokePendingInvite, setPendingToken } from '../src/features/invite/pendingInvite';
import { setTokenGetter } from '../src/lib/api';
import { SessionProvider } from '../src/shell/SessionContext';
import { Toaster, toast } from '../src/ui';

const TOKEN = 'abcdefghijklmnop1234';
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const me: MeResponse = {
  user: { id: 'u1', name: 'Pat', email: 'p@gmail.com', isDemo: false },
  roles: { parent: false, adminOrgs: [], teacherOrgs: [], homeCaregiverFamilies: [] },
};

type Call = { method: string; path: string; body?: any };
let calls: Call[] = [];
let children: { id: string; name: string }[] = [];
let mine: { id: string; orgName: string; childName: string }[] = [];
let peekMasked = 'p•••@gmail.com';
let needsConsent = false;
let consented = false;
let acceptError: { code: string; message: string; status: number } | null = null;

beforeEach(() => {
  localStorage.clear();
  toast.clear();
  calls = [];
  children = [];
  mine = [];
  acceptError = null;
  needsConsent = false;
  consented = false;
  peekMasked = 'p•••@gmail.com';
  forgetInviteAnswers();
  appHandlers.state = [];
  plugin.getReferrer.mockReset();
  signOut.mockClear();
  setTokenGetter(async () => 't');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = (init.method ?? 'GET').toUpperCase();
      const path = new URL(String(url), 'http://x').pathname.replace(/^.*\/api/, '');
      calls.push({ method, path, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
      if (method === 'POST' && path === '/children') {
        children.push({ id: 'kid1', name: calls[calls.length - 1]!.body.name });
        return json({ id: 'kid1' }, 201);
      }
      if (method === 'POST' && path === '/me/consent') {
        consented = true;
        return json({ parentConsentAt: 1 });
      }
      if (path === '/children') return json({ children });
      if (path === '/family-invites/mine') return json(mine);
      if (path === '/family-invites/peek') return json({ orgName: 'Little Sprouts Daycare', childName: 'Mia', emailMasked: peekMasked });
      if (path === '/family-invites/accept') {
        if (needsConsent && !consented && children.length === 0) return json({ error: { code: 'INVALID', message: "Please confirm you're the parent or guardian" } }, 400);
        if (acceptError) return json({ error: { code: acceptError.code, message: acceptError.message } }, acceptError.status);
        return json({ ok: true, orgName: 'Little Sprouts Daycare', childId: 'c9' });
      }
      if (path === '/invites/director/accept') return json({ ok: true, orgId: 'o1' });
      return json({});
    }),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <SessionProvider me={me}>
          <InviteBridge />
        </SessionProvider>
      </MemoryRouter>
      <Toaster />
    </QueryClientProvider>,
  );
const resume = () => act(async () => appHandlers.state.forEach((h) => h({ isActive: true })));
const peeks = () => calls.filter((c) => c.path === '/family-invites/peek');
const accepts = () => calls.filter((c) => c.method === 'POST' && c.path === '/family-invites/accept');

describe('install referrer', () => {
  it('referrer invite=abc stores abc once', async () => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    plugin.getReferrer.mockResolvedValue({ referrer: 'utm_source=google-play&invite=abcdefghijklmnop&utm_medium=organic' });
    expect(await readInstallReferrerToken()).toBe('abcdefghijklmnop');
    expect(await getPendingToken('invite')).toBe('abcdefghijklmnop');
    // the first-launch flag is set: a second launch does not read it again, even after the token is used up
    localStorage.removeItem('CapacitorStorage.pending_invite_token');
    expect(await readInstallReferrerToken()).toBeNull();
    expect(plugin.getReferrer).toHaveBeenCalledTimes(1);
    expect(await getPendingToken('invite')).toBeNull();
  });

  it('keeps a director token from the referrer, and never reads on the web or iOS', async () => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    plugin.getReferrer.mockResolvedValue({ referrer: 'director=dtok1234567890abc' });
    expect(await readInstallReferrerToken()).toBeNull();
    expect(await getPendingToken('director')).toBe('dtok1234567890abc');
    localStorage.clear();
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('ios');
    await readInstallReferrerToken();
    expect(plugin.getReferrer).toHaveBeenCalledTimes(1);
  });

  it('a link token that is already waiting wins over the referrer', async () => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    await setPendingToken('invite', 'fromlink12345678');
    plugin.getReferrer.mockResolvedValue({ referrer: 'invite=fromstore1234567' });
    await readInstallReferrerToken();
    expect(await getPendingToken('invite')).toBe('fromlink12345678');
  });
});

describe('app links', () => {
  it('app link /i/abc stores abc', async () => {
    expect(await captureInviteLink('https://everthere.example/i/abcdefghijklmnop')).toBe(true);
    expect(await getPendingToken('invite')).toBe('abcdefghijklmnop');
  });
  it('a newer link replaces the waiting token, and /i/d/ is a director link', async () => {
    await captureInviteLink('https://everthere.example/i/first0123456789ab');
    await captureInviteLink('https://everthere.example/i/second0123456789a');
    expect(await getPendingToken('invite')).toBe('second0123456789a');
    await captureInviteLink('https://everthere.example/i/d/boss0123456789abc');
    expect(await getPendingToken('director')).toBe('boss0123456789abc');
    expect(await getPendingToken('invite')).toBe('second0123456789a');
  });
  it('a "not meant for me" link is never taken as an invite, and goes to the browser page instead', async () => {
    expect(await captureInviteLink(`https://h.example/i/${TOKEN}?not-me=1`)).toBe(false);
    expect(await captureInviteLink(`https://h.example/n/${TOKEN}`)).toBe(false);
    expect(await getPendingToken('invite')).toBeNull();
    expect(notMeBrowserUrl(`https://h.example/i/${TOKEN}?not-me=1`)).toBe(`https://h.example/n/${TOKEN}`);
    expect(notMeBrowserUrl(`https://h.example/i/${TOKEN}`)).toBeNull();
  });
  it('a token outside the server bounds is not kept', async () => {
    expect(await captureInviteLink('https://h.example/i/abc')).toBe(false);
    expect(await getPendingToken('invite')).toBeNull();
  });
  it('ignores other links', async () => {
    expect(await captureInviteLink('https://everthere.example/privacy')).toBe(false);
    expect(await captureInviteLink('not a url')).toBe(false);
  });
});

describe('accepting after sign-in', () => {
  it('accept after sign-in posts the token and clears it', async () => {
    await setPendingToken('invite', TOKEN);
    mount();
    expect(await screen.findByText("You're connected to Little Sprouts Daycare.")).toBeInTheDocument();
    expect(accepts()).toHaveLength(1);
    expect(accepts()[0]!.body).toEqual({ token: TOKEN });
    expect(await getPendingToken('invite')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('wrong email shows the masked message and keeps the token; the button signs out', async () => {
    acceptError = { code: 'INVITE_WRONG_EMAIL', message: 'This invite was sent to p•••@gmail.com. Sign in with that email to accept it.', status: 403 };
    await setPendingToken('invite', TOKEN);
    const user = userEvent.setup();
    mount();
    expect(await screen.findByText('This invite was sent to p•••@gmail.com. Sign in with that email to accept it.')).toBeInTheDocument();
    expect(await getPendingToken('invite')).toBe(TOKEN);
    await user.click(screen.getByRole('button', { name: 'Sign in with a different email' }));
    await waitFor(() => expect(signOut).toHaveBeenCalled());
    expect(await getPendingToken('invite')).toBe(TOKEN); // survives sign-out
  });

  it('technical server text on a wrong email becomes a plain sentence', async () => {
    acceptError = { code: 'INVITE_WRONG_EMAIL', message: 'emailLc mismatch: undefined', status: 403 };
    await setPendingToken('invite', TOKEN);
    mount();
    expect(await screen.findByText(/different email/i, { selector: 'p' })).toBeInTheDocument();
    expect(screen.queryByText(/emailLc/)).toBeNull();
  });

  it('a dead invite clears the token and says so', async () => {
    acceptError = { code: 'INVITE_INVALID', message: 'Invite is not valid', status: 400 };
    await setPendingToken('invite', TOKEN);
    mount();
    expect(await screen.findByText('This invite has expired. Ask the daycare to send a new one.')).toBeInTheDocument();
    expect(await getPendingToken('invite')).toBeNull();
  });

  it('a dead invite from the store install record (an old one after a reinstall) is dropped quietly', async () => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    plugin.getReferrer.mockResolvedValue({ referrer: `invite=${TOKEN}` });
    await readInstallReferrerToken();
    acceptError = { code: 'INVITE_INVALID', message: 'Invite is not valid', status: 400 };
    mount();
    await waitFor(() => expect(accepts()).toHaveLength(1));
    await waitFor(async () => expect(await getPendingToken('invite')).toBeNull());
    expect(screen.queryByText(/This invite has expired/)).toBeNull();
    expect(localStorage.getItem('CapacitorStorage.pending_invite_from_store')).toBeNull();
  });

  it('the same quiet drop when the family already has children (the invite is checked first)', async () => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    plugin.getReferrer.mockResolvedValue({ referrer: `invite=${TOKEN}` });
    await readInstallReferrerToken();
    children = [{ id: 'kid1', name: 'Leo' }];
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/family-invites/peek')) return json({ error: { code: 'INVITE_INVALID', message: 'Invite is not valid' } }, 400);
      return base(url, init);
    }));
    mount();
    await waitFor(async () => expect(await getPendingToken('invite')).toBeNull());
    expect(screen.queryByText(/This invite has expired/)).toBeNull();
    expect(accepts()).toHaveLength(0);
  });

  it('a link opened after the store token makes a dead invite speak up again', async () => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    plugin.getReferrer.mockResolvedValue({ referrer: 'invite=fromstore1234567' });
    await readInstallReferrerToken();
    await setPendingToken('invite', TOKEN); // the parent tapped the emailed link
    acceptError = { code: 'INVITE_INVALID', message: 'Invite is not valid', status: 400 };
    mount();
    expect(await screen.findByText('This invite has expired. Ask the daycare to send a new one.')).toBeInTheDocument();
  });

  it('a network failure keeps the token for the next try', async () => {
    await setPendingToken('invite', TOKEN);
    (fetch as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => {
      if (String(url).endsWith('/children')) return json({ children: [] });
      throw new TypeError('offline');
    });
    mount();
    await waitFor(() => expect((fetch as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(await getPendingToken('invite')).toBe(TOKEN);
  });

  it('family with children sees the child picker', async () => {
    children = [{ id: 'c1', name: 'Leo' }, { id: 'c2', name: 'Zoe' }];
    await setPendingToken('invite', TOKEN);
    const user = userEvent.setup();
    mount();
    expect(await screen.findByText('Which child goes to Little Sprouts Daycare?')).toBeInTheDocument();
    expect(accepts()).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Leo' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Zoe' }));
    await waitFor(() => expect(accepts()).toHaveLength(1));
    expect(accepts()[0]!.body).toEqual({ token: TOKEN, existingChildId: 'c2' });
    expect(await getPendingToken('invite')).toBeNull();
  });

  it('"Add <child>" accepts without choosing an existing child', async () => {
    children = [{ id: 'c1', name: 'Leo' }];
    await setPendingToken('invite', TOKEN);
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', { name: 'Add Mia' }));
    await waitFor(() => expect(accepts()).toHaveLength(1));
    expect(accepts()[0]!.body).toEqual({ token: TOKEN });
  });

  it('a director link goes to the director accept route', async () => {
    await setPendingToken('director', 'dirtoken1234567890');
    mount();
    await waitFor(() => expect(calls.some((c) => c.path === '/invites/director/accept')).toBe(true));
    expect(calls.find((c) => c.path === '/invites/director/accept')!.body).toEqual({ token: 'dirtoken1234567890' });
    await waitFor(async () => expect(await getPendingToken('director')).toBeNull());
  });
});

describe('the safety-net prompt', () => {
  it('prompt shows daycare and child and Not now hides it', async () => {
    mine = [{ id: 'i1', orgName: 'Little Sprouts Daycare', childName: 'Mia' }];
    const user = userEvent.setup();
    mount();
    expect(await screen.findByText('Little Sprouts Daycare invited you to connect Mia')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByText('Little Sprouts Daycare invited you to connect Mia')).toBeNull());
    expect(accepts()).toHaveLength(0);
  });

  it('Accept sends the invite id', async () => {
    mine = [{ id: 'i1', orgName: 'Little Sprouts Daycare', childName: 'Mia' }];
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(accepts()).toHaveLength(1));
    expect(accepts()[0]!.body).toEqual({ inviteId: 'i1' });
  });

  it('is not shown while a link invite is waiting', async () => {
    mine = [{ id: 'i1', orgName: 'Little Sprouts Daycare', childName: 'Mia' }];
    acceptError = { code: 'INVITE_WRONG_EMAIL', message: 'This invite was sent to q•••@gmail.com. Sign in with that email to accept it.', status: 403 };
    await setPendingToken('invite', TOKEN);
    mount();
    await screen.findByText(/This invite was sent to/);
    expect(calls.some((c) => c.path === '/family-invites/mine')).toBe(false);
  });
});

describe('install referrer trouble and races', () => {
  it('a rejection leaves the first-launch flag unset, so the next launch asks again', async () => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    plugin.getReferrer.mockRejectedValueOnce(new Error('unavailable'));
    expect(await readInstallReferrerToken()).toBeNull();
    plugin.getReferrer.mockResolvedValue({ referrer: 'invite=abcdefghijklmnop' });
    expect(await readInstallReferrerToken()).toBe('abcdefghijklmnop');
    expect(plugin.getReferrer).toHaveBeenCalledTimes(2);
  });

  it('a link that arrives while the referrer is being read still wins', async () => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    plugin.getReferrer.mockImplementation(async () => {
      await captureInviteLink('https://h.example/i/fromthelink123456');
      return { referrer: 'invite=fromthestore12345' };
    });
    await readInstallReferrerToken();
    expect(await getPendingToken('invite')).toBe('fromthelink123456');
  });

  it('a null referrer (Play can not give one) is final', async () => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    plugin.getReferrer.mockResolvedValue({ referrer: null });
    await readInstallReferrerToken();
    await readInstallReferrerToken();
    expect(plugin.getReferrer).toHaveBeenCalledTimes(1);
  });
});

describe('consent first', () => {
  it('keeps the token silently, then accepts right after the consent step', async () => {
    acceptError = { code: 'INVALID', message: "Please confirm you're the parent or guardian", status: 400 };
    await setPendingToken('invite', TOKEN);
    mount();
    await waitFor(() => expect(accepts()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(await getPendingToken('invite')).toBe(TOKEN);
    expect(screen.queryByText(/parent or guardian/i)).toBeNull();
    acceptError = null; // the consent step finishes
    act(() => pokePendingInvite());
    expect(await screen.findByText("You're connected to Little Sprouts Daycare.")).toBeInTheDocument();
    expect(accepts()).toHaveLength(2);
    expect(await getPendingToken('invite')).toBeNull();
  });
});

describe('a new parent finishing the first-child step', () => {
  it('the invite is not accepted until the child exists, then the picker offers that child', async () => {
    const { ParentStart } = await import('../src/features/onboarding/ParentStart');
    needsConsent = true;
    await setPendingToken('invite', TOKEN);
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <SessionProvider me={me}>
            <InviteBridge />
            <ParentStart />
          </SessionProvider>
        </MemoryRouter>
        <Toaster />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(accepts()).toHaveLength(1)); // refused: consent first
    await user.type(screen.getByLabelText(/first name/i), 'Leo');
    fireEvent.change(screen.getByLabelText(/birthday/i), { target: { value: '2022-03-04' } });
    await user.click(screen.getByRole('checkbox', { name: /parent or guardian/i }));
    await user.click(screen.getByRole('button', { name: /continue/i }));
    expect(await screen.findByText('Which child goes to Little Sprouts Daycare?')).toBeInTheDocument();
    const at = (p: string) => calls.findIndex((c) => c.path === p && c.method === 'POST');
    expect(accepts()).toHaveLength(1); // nothing accepted between the consent and the child
    expect(at('/me/consent')).toBeGreaterThan(calls.indexOf(accepts()[0]!));
    expect(peeks()[0] && calls.indexOf(peeks()[0]!)).toBeGreaterThan(at('/children'));
    expect(screen.getByRole('button', { name: 'Leo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add Mia' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Leo' }));
    await waitFor(() => expect(accepts()).toHaveLength(2));
    expect(accepts()[1]!.body).toEqual({ token: TOKEN, existingChildId: 'kid1' });
  });

  it('resumes while waiting for the consent step do not post accept again', async () => {
    needsConsent = true;
    await setPendingToken('invite', TOKEN);
    mount();
    await waitFor(() => expect(accepts()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    await resume();
    await resume();
    await new Promise((r) => setTimeout(r, 30));
    expect(accepts()).toHaveLength(1);
  });

  it('closing a picker opened from the prompt counts as Not now', async () => {
    mine = [{ id: 'i1', orgName: 'Little Sprouts Daycare', childName: 'Mia' }];
    children = [{ id: 'c1', name: 'Leo' }];
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', { name: 'Accept' }));
    await screen.findByText('Which child goes to Little Sprouts Daycare?');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByText(/Which child/)).toBeNull());
    await new Promise((r) => setTimeout(r, 60));
    await waitFor(() => expect(screen.queryByText('Little Sprouts Daycare invited you to connect Mia')).toBeNull());
  });

  it('a prompt Accept before the first child says to add the child first', async () => {
    needsConsent = true;
    mine = [{ id: 'i1', orgName: 'Little Sprouts Daycare', childName: 'Mia' }];
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', { name: 'Accept' }));
    expect(await screen.findByText('Add your child first, then try again.')).toBeInTheDocument();
  });
});

describe('quiet while nothing changed', () => {
  function Walker() {
    const go = useNavigate();
    return (
      <>
        <button onClick={() => go('/a')}>to a</button>
        <button onClick={() => go('/b')}>to b</button>
      </>
    );
  }
  const mountWalker = () =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <SessionProvider me={me}>
            <InviteBridge />
            <Walker />
          </SessionProvider>
        </MemoryRouter>
        <Toaster />
      </QueryClientProvider>,
    );

  it('navigating between routes with a kept token sends no extra requests', async () => {
    acceptError = { code: 'INVALID', message: "Please confirm you're the parent or guardian", status: 400 };
    await setPendingToken('invite', TOKEN);
    const user = userEvent.setup();
    mountWalker();
    await waitFor(() => expect(accepts()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    const before = calls.length;
    await user.click(screen.getByRole('button', { name: 'to a' }));
    await user.click(screen.getByRole('button', { name: 'to b' }));
    await user.click(screen.getByRole('button', { name: 'to a' }));
    await new Promise((r) => setTimeout(r, 30));
    expect(calls.length).toBe(before);
  });

  it('wrong email with children, then two resumes: one sheet, no accept, no repeated peeks', async () => {
    children = [{ id: 'c1', name: 'Leo' }];
    peekMasked = 'q•••@gmail.com';
    await setPendingToken('invite', TOKEN);
    const user = userEvent.setup();
    mount();
    expect(await screen.findByText('This invite was sent to q•••@gmail.com. Sign in with that email to accept it.')).toBeInTheDocument();
    expect(screen.queryByText(/Which child/)).toBeNull();
    expect(accepts()).toHaveLength(0);
    await resume(); // sheet open: skipped
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByText(/This invite was sent to/)).toBeNull());
    await resume();
    await resume();
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText(/This invite was sent to/)).toBeNull();
    expect(peeks()).toHaveLength(1);
    expect(accepts()).toHaveLength(0);
    expect(await getPendingToken('invite')).toBe(TOKEN);
  });

  it('a picker the parent closed is not asked again this launch', async () => {
    children = [{ id: 'c1', name: 'Leo' }];
    await setPendingToken('invite', TOKEN);
    const user = userEvent.setup();
    mount();
    await screen.findByText('Which child goes to Little Sprouts Daycare?');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByText(/Which child/)).toBeNull());
    await resume();
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText(/Which child/)).toBeNull();
    expect(peeks()).toHaveLength(1);
  });

  it('the safety-net prompt still shows for a token that got the wrong-email answer', async () => {
    mine = [{ id: 'i1', orgName: 'Little Sprouts Daycare', childName: 'Mia' }];
    acceptError = { code: 'INVITE_WRONG_EMAIL', message: 'This invite was sent to q•••@gmail.com. Sign in with that email to accept it.', status: 403 };
    await setPendingToken('invite', TOKEN);
    const user = userEvent.setup();
    mount();
    await screen.findByText(/This invite was sent to/);
    await user.keyboard('{Escape}');
    expect(await screen.findByText('Little Sprouts Daycare invited you to connect Mia')).toBeInTheDocument();
  });

  it('Accept on the prompt with children shows the picker with the prompt gone', async () => {
    mine = [{ id: 'i1', orgName: 'Little Sprouts Daycare', childName: 'Mia' }];
    children = [{ id: 'c1', name: 'Leo' }];
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', { name: 'Accept' }));
    expect(await screen.findByText('Which child goes to Little Sprouts Daycare?')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Little Sprouts Daycare invited you to connect Mia')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Leo' }));
    await waitFor(() => expect(accepts()).toHaveLength(1));
    expect(accepts()[0]!.body).toEqual({ inviteId: 'i1', existingChildId: 'c1' });
  });
});
