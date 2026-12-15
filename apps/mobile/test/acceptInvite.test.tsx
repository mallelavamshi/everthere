import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { Capacitor } from '@capacitor/core';
import type { MeResponse } from '@everthere/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const plugin = vi.hoisted(() => ({ getReferrer: vi.fn() }));
vi.mock('@capacitor/core', async (orig) => {
  const actual = await orig<typeof import('@capacitor/core')>();
  return { ...actual, registerPlugin: (name: string, impl?: never) => (name === 'InstallReferrer' ? plugin : actual.registerPlugin(name, impl)) };
});
vi.mock('@capacitor/app', () => ({ App: { addListener: vi.fn(async () => ({ remove: async () => {} })), exitApp: vi.fn() } }));
const signOut = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@clerk/react', () => ({ useClerk: () => ({ signOut }) }));

import { InviteBridge } from '../src/features/invite/InvitePrompt';
import { readInstallReferrerToken } from '../src/features/invite/installReferrer';
import { captureInviteLink, getPendingToken, setPendingToken } from '../src/features/invite/pendingInvite';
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
let acceptError: { code: string; message: string; status: number } | null = null;

beforeEach(() => {
  localStorage.clear();
  toast.clear();
  calls = [];
  children = [];
  mine = [];
  acceptError = null;
  plugin.getReferrer.mockReset();
  signOut.mockClear();
  setTokenGetter(async () => 't');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = (init.method ?? 'GET').toUpperCase();
      const path = new URL(String(url), 'http://x').pathname.replace(/^.*\/api/, '');
      calls.push({ method, path, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
      if (path === '/children') return json({ children });
      if (path === '/family-invites/mine') return json(mine);
      if (path === '/family-invites/peek') return json({ orgName: 'Little Sprouts Daycare', childName: 'Mia', emailMasked: 'p•••@gmail.com' });
      if (path === '/family-invites/accept') {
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
const accepts = () => calls.filter((c) => c.method === 'POST' && c.path === '/family-invites/accept');

describe('install referrer', () => {
  it('referrer invite=abc stores abc once', async () => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    plugin.getReferrer.mockResolvedValue({ referrer: 'utm_source=google-play&invite=abc&utm_medium=organic' });
    expect(await readInstallReferrerToken()).toBe('abc');
    expect(await getPendingToken('invite')).toBe('abc');
    // the first-launch flag is set: a second launch does not read it again, even after the token is used up
    localStorage.removeItem('CapacitorStorage.pending_invite_token');
    expect(await readInstallReferrerToken()).toBeNull();
    expect(plugin.getReferrer).toHaveBeenCalledTimes(1);
    expect(await getPendingToken('invite')).toBeNull();
  });

  it('keeps a director token from the referrer, and never reads on the web or iOS', async () => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    plugin.getReferrer.mockResolvedValue({ referrer: 'director=dtok123' });
    expect(await readInstallReferrerToken()).toBeNull();
    expect(await getPendingToken('director')).toBe('dtok123');
    localStorage.clear();
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('ios');
    await readInstallReferrerToken();
    expect(plugin.getReferrer).toHaveBeenCalledTimes(1);
  });

  it('a link token that is already waiting wins over the referrer', async () => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    await setPendingToken('invite', 'fromlink');
    plugin.getReferrer.mockResolvedValue({ referrer: 'invite=fromstore' });
    await readInstallReferrerToken();
    expect(await getPendingToken('invite')).toBe('fromlink');
  });
});

describe('app links', () => {
  it('app link /i/abc stores abc', async () => {
    expect(await captureInviteLink('https://everthere.example/i/abc')).toBe(true);
    expect(await getPendingToken('invite')).toBe('abc');
  });
  it('a newer link replaces the waiting token, and /i/d/ is a director link', async () => {
    await captureInviteLink('https://everthere.example/i/first');
    await captureInviteLink('https://everthere.example/i/second');
    expect(await getPendingToken('invite')).toBe('second');
    await captureInviteLink('https://everthere.example/i/d/boss');
    expect(await getPendingToken('director')).toBe('boss');
    expect(await getPendingToken('invite')).toBe('second');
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
