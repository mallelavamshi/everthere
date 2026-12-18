import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@capacitor/app', () => ({
  App: { addListener: vi.fn(async () => ({ remove: async () => {} })), exitApp: vi.fn() },
}));
const auth = { isLoaded: true, userId: 'userA' as string | null };
const signOut = vi.fn(async () => {});
vi.mock('@clerk/react', () => ({
  useAuth: () => ({ ...auth, getToken: async () => 'tok' }),
  useClerk: () => ({ signOut }),
}));

import { PlatformShell } from '../src/features/platform/Banner';
import { AuthGate } from '../src/shell/AuthGate';
import { AuthOpsProvider, type AuthOps } from '../src/features/onboarding/authOps';
import { queryClient } from '../src/lib/queries';
import { ApiError, setTokenGetter } from '../src/lib/api';
import { markAvatarUnavailable, resetPlatformState } from '../src/lib/platformState';
import { setLastUser } from '../src/lib/storage';
import { LiveSession } from '../src/live/LiveSession';
import { __resetLiveChainForTests } from '../src/live/useNapsterSession';
import { AvatarPicker } from '../src/features/caregiver/AvatarPicker';
import { ChildTile } from '../src/features/caregiver/ChildTile';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const refusal = (code: string, status = 403) => json({ error: { code, message: code } }, status);
const me = {
  user: { id: 'u1', name: 'Alice', email: 'a@e.com', isDemo: false },
  roles: { parent: true, adminOrgs: [], teacherOrgs: [], homeCaregiverFamilies: [] },
};

/** Fresh client per test: no cached status from the one before. */
function shell(client = new QueryClient()) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PlatformShell>
          <p>app content</p>
        </PlatformShell>
      </MemoryRouter>
    </QueryClientProvider>
  );
}
const status = (banner: unknown) => vi.stubGlobal('fetch', vi.fn(async () => json({ banner, callsPaused: false })));

beforeEach(() => {
  resetPlatformState();
  __resetLiveChainForTests();
  queryClient.clear();
  setTokenGetter(null);
  signOut.mockClear();
  auth.userId = 'userA';
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('announcement banner', () => {
  it('banner shows the status text', async () => {
    status({ text: 'We are updating things tonight.', level: 'warning', endsAt: null });
    render(shell());
    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent('We are updating things tonight.');
    expect(banner).toHaveClass('bg-sun');
    expect(screen.getByText('app content')).toBeInTheDocument();
  });

  it('info banners use the calm colour', async () => {
    status({ text: 'New avatars are here.', level: 'info', endsAt: null });
    render(shell());
    expect(await screen.findByRole('status')).toHaveClass('bg-mint');
  });

  it('no banner when null', async () => {
    status(null);
    render(shell());
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('a failing status request shows nothing and does not block the app', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => refusal('INTERNAL', 500)));
    render(shell());
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('app content')).toBeInTheDocument();
  });

  it('can be closed for the session, and returns when the text changes', async () => {
    status({ text: 'First news', level: 'info', endsAt: null });
    const client = new QueryClient();
    render(shell(client));
    await userEvent.click(await screen.findByRole('button', { name: 'Close announcement' }));
    expect(screen.queryByRole('status')).toBeNull();
    status({ text: 'Second news', level: 'info', endsAt: null });
    await act(async () => {
      await client.refetchQueries({ queryKey: ['platform', 'status'] });
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Second news');
  });
});

describe('paused account', () => {
  const gate = () => (
    <QueryClientProvider client={queryClient}>
      <AuthOpsProvider value={{} as AuthOps}>
        <MemoryRouter initialEntries={['/']}>
          <AuthGate />
        </MemoryRouter>
      </AuthOpsProvider>
    </QueryClientProvider>
  );
  const suspendedFetch = () =>
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).endsWith('/api/me') ? json(me) : refusal('ACCOUNT_SUSPENDED'))));

  it('ACCOUNT_SUSPENDED shows the paused screen with sign out', async () => {
    await setLastUser('userA');
    vi.stubEnv('VITE_SUPPORT_EMAIL', 'help@example.test');
    suspendedFetch();
    render(gate());
    expect(await screen.findByText('Your account is paused. Please contact help@example.test.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete my account' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(signOut).toHaveBeenCalled());
  });

  it('without a support address it just says to contact support', async () => {
    await setLastUser('userA');
    vi.stubEnv('VITE_SUPPORT_EMAIL', '');
    suspendedFetch();
    render(gate());
    expect(await screen.findByText('Your account is paused. Please contact support.')).toBeInTheDocument();
  });
});

describe('call start refusals', () => {
  const failStart = async (code: string, message = code) => {
    let getToken: (() => Promise<string>) | null = null;
    const inst = { destroy() {}, sendCommand() {}, muteMic() {}, unmuteMic() {}, setAudioVolume() {} };
    const sdk = {
      init: vi.fn(async (gt: () => Promise<string>) => {
        getToken = gt;
        return inst;
      }),
    };
    const start = vi.fn(async () => {
      throw new ApiError(code as never, message, 409);
    });
    render(
      <LiveSession mode="child" avatarId="a1" childId="c1" reason="missing_parent" childName="Mia" caregiverName="Ms. Jess" parentTitle="Mom" onDone={vi.fn()} sdk={sdk as never} request={vi.fn(async () => ({}))} start={start} />,
    );
    await act(async () => {});
    await act(async () => {
      await getToken!().catch(() => {});
    });
  };

  it('CALLS_PAUSED on start shows the pause message', async () => {
    await failStart('CALLS_PAUSED');
    expect(screen.getByText('Calls are paused for a short while. Please try again soon.')).toBeInTheDocument();
  });

  it.each([
    ['FAMILY_CALLS_PAUSED', 'Calls are paused on this account. Please contact support.'],
    ['AVATAR_DISABLED', "This avatar isn't available right now."],
    ['FAMILY_DAILY_CAP', "Today's call time is used up. Calls can start again tomorrow."],
    ['DAYCARE_NOT_APPROVED', "This daycare can't start calls yet."],
  ])('%s shows its own plain message', async (code, text) => {
    await failStart(code);
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it('DEMO_MINUTES_USED shows the server message', async () => {
    await failStart('DEMO_MINUTES_USED', 'The demo minutes for May are all used.');
    expect(screen.getByText('The demo minutes for May are all used.')).toBeInTheDocument();
  });

  it('AVATAR_DISABLED marks that avatar as not available in the roster and the picker', async () => {
    const avatars = [
      { avatarId: 'a1', parentTitle: 'Mommy' },
      { avatarId: 'a2', parentTitle: 'Daddy' },
    ];
    const tile = { key: 'k', childId: 'c1', name: 'Mia', status: 'ready' as const, readyAvatars: [avatars[0]!] };
    const view = render(<ChildTile tile={tile} onTap={vi.fn()} />);
    expect(screen.queryByText('Not available right now')).toBeNull();
    await failStart('AVATAR_DISABLED');
    view.unmount();
    render(<ChildTile tile={tile} onTap={vi.fn()} />);
    expect(screen.getByText('Not available right now')).toBeInTheDocument();
    render(<AvatarPicker open onClose={vi.fn()} childName="Mia" avatars={avatars} onPick={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Call Mommy' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Call Daddy' })).toBeEnabled();
  });

  it('an avatar the roster itself says is off shows the same label', () => {
    markAvatarUnavailable('zzz');
    const tile = { key: 'k', childId: 'c1', name: 'Mia', status: 'ready' as const, readyAvatars: [{ avatarId: 'a9', parentTitle: 'Mommy', disabled: true }] };
    render(<ChildTile tile={tile} onTap={vi.fn()} />);
    expect(screen.getByText('Not available right now')).toBeInTheDocument();
  });
});
