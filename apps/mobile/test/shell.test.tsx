import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeResponse } from '@everthere/shared';

const signOut = vi.fn(async () => {});
vi.mock('@clerk/react', () => ({ useClerk: () => ({ signOut }), useAuth: () => ({ getToken: async () => 't' }) }));

import { OfflineBanner } from '../src/shell/OfflineBanner';
import { ProfileSheet } from '../src/shell/ProfileSheet';
import { networkStatus } from '../src/lib/native';
import { getActingToken, getRolePref, setActingToken, setRolePref } from '../src/lib/storage';

beforeEach(() => {
  networkStatus.reset();
  signOut.mockClear();
});
afterEach(() => vi.restoreAllMocks());

describe('OfflineBanner', () => {
  it('shows on a network failure and clears on the next success', () => {
    render(<OfflineBanner />);
    expect(screen.queryByText(/offline/i)).toBeNull();
    act(() => networkStatus.reportFailure());
    expect(screen.queryByText(/offline/i)).toBeNull(); // debounced: needs 2 consecutive failures
    act(() => networkStatus.reportFailure());
    expect(screen.getByText("You're offline — we'll reconnect soon 💛")).toBeInTheDocument();
    act(() => networkStatus.reportSuccess());
    expect(screen.queryByText(/offline/i)).toBeNull();
  });

  it('shows while navigator.onLine is false', () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    render(<OfflineBanner />);
    expect(screen.getByRole('status')).toBeInTheDocument();
    onLine.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(screen.queryByRole('status')).toBeNull();
  });
});

const me = (roles: Partial<MeResponse['roles']>, isDemo = false): MeResponse => ({
  user: { id: 'u', name: 'Kim Lee', email: 'k@e.com', isDemo },
  roles: { parent: false, adminOrgs: [], teacherOrgs: [], homeCaregiverFamilies: [], ...roles },
});

function renderSheet(m: MeResponse, qc = new QueryClient()) {
  const onRole = vi.fn();
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <ProfileSheet open onClose={() => {}} me={m} onSwitchRole={onRole} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { qc, onRole };
}

describe('ProfileSheet', () => {
  it('shows name, demo badge, and hides the role switcher with one role', () => {
    renderSheet(me({ parent: true }, true));
    expect(screen.getByText('Kim Lee')).toBeInTheDocument();
    expect(screen.getByText(/demo/i)).toBeInTheDocument();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('shows the role switcher only with more than one role and switches', async () => {
    const { onRole } = renderSheet(me({ parent: true, adminOrgs: [{ id: 'o', name: 'O' }] }));
    await userEvent.click(screen.getByRole('radio', { name: /parent/i }));
    expect(onRole).toHaveBeenCalledWith('parent');
  });

  it('Delete account asks to type DELETE, calls DELETE /me, then signs out', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }));
    renderSheet(me({ parent: true }));
    await userEvent.click(screen.getByRole('button', { name: /delete my account/i }));
    const go = screen.getByRole('button', { name: /delete forever/i });
    expect(go).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/type delete/i), 'delete');
    expect(go).toBeEnabled();
    await userEvent.click(go);
    await waitFor(() => expect(signOut).toHaveBeenCalled());
    const [url, init] = fetchSpy.mock.calls.find(([u]) => String(u).endsWith('/me'))!;
    expect(String(url)).toMatch(/\/api\/me$/);
    expect(init?.method).toBe('DELETE');
    expect(JSON.parse(String(init?.body))).toEqual({ confirm: 'DELETE' });
  });

  it('a failed delete keeps the person signed in', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'x' } }), { status: 502 }));
    renderSheet(me({ parent: true }));
    await userEvent.click(screen.getByRole('button', { name: /delete my account/i }));
    await userEvent.type(screen.getByLabelText(/type delete/i), 'DELETE');
    await userEvent.click(screen.getByRole('button', { name: /delete forever/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /delete forever/i })).toBeEnabled());
    expect(signOut).not.toHaveBeenCalled();
  });

  it('a parent sees the billing warning before the DELETE step when billing is on', async () => {
    vi.stubEnv('VITE_BILLING_ENABLED', '1');
    try {
      renderSheet(me({ parent: true }));
      await userEvent.click(screen.getByRole('button', { name: /delete my account/i }));
      expect(screen.getByText("Cancel your subscription in Google Play first. Deleting your account doesn't stop billing.")).toBeInTheDocument();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('no billing warning when billing is off', async () => {
    renderSheet(me({ parent: true }));
    await userEvent.click(screen.getByRole('button', { name: /delete my account/i }));
    expect(screen.queryByText(/Cancel your subscription in Google Play first/)).toBeNull();
  });

  it('a nanny has "Delete my account" with the same flow, without the parent billing warning', async () => {
    vi.stubEnv('VITE_BILLING_ENABLED', '1');
    try {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }));
      renderSheet(me({ homeCaregiverFamilies: [{ id: 'f', label: 'The Lees' }] }));
      await userEvent.click(screen.getByRole('button', { name: /delete my account/i }));
      expect(screen.queryByText(/Cancel your subscription in Google Play first/)).toBeNull();
      expect(screen.queryByText(/your avatar/i)).toBeNull();
      await userEvent.type(screen.getByLabelText(/type delete/i), 'DELETE');
      await userEvent.click(screen.getByRole('button', { name: /delete forever/i }));
      await waitFor(() => expect(signOut).toHaveBeenCalled());
      expect(fetchSpy.mock.calls.some(([u, init]) => String(u).endsWith('/api/me') && init?.method === 'DELETE')).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('the shared demo account has no Delete account button', () => {
    renderSheet(me({ parent: true }, true));
    expect(screen.queryByRole('button', { name: /delete my account/i })).toBeNull();
  });

  it('sign out clears the acting token, the role preference and the query cache', async () => {
    await setActingToken({ token: 'a', expiresAt: Date.now() + 60_000 });
    await setRolePref('admin');
    const qc = new QueryClient();
    qc.setQueryData(['me'], { x: 1 });
    renderSheet(me({ parent: true }), qc);
    await userEvent.click(screen.getByRole('button', { name: /sign out/i }));
    await waitFor(async () => {
      expect(signOut).toHaveBeenCalled();
      expect(await getActingToken()).toBeNull();
      expect(await getRolePref()).toBeNull();
      expect(qc.getQueryData(['me'])).toBeUndefined();
    });
  });
});
