import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ChildView } from '@everthere/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CaregiversTab } from '../src/features/caregivers/CaregiversTab';
import { SessionProvider } from '../src/shell/SessionContext';
import { AddNannySheet } from '../src/features/caregivers/AddNannySheet';
import { NannySignIn } from '../src/features/onboarding/NannySignIn';
import { AuthOpsProvider, type AuthOps } from '../src/features/onboarding/authOps';
import { setTokenGetter } from '../src/lib/api';
import { toast } from '../src/ui/toast';

vi.mock('@clerk/react', () => ({ useClerk: () => ({ signOut: async () => {} }), useAuth: () => ({ getToken: async () => 't' }) }));
const shareMock = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('@capacitor/share', () => ({ Share: { share: shareMock } }));

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const leo = { id: 'c1', name: 'Leo', familyId: 'f1' } as ChildView;

interface Req { method: string; url: string; body?: Record<string, unknown> }
function stub(handler: (r: Req) => Response): Req[] {
  const reqs: Req[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const r: Req = { method: init?.method ?? 'GET', url: String(url), body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined };
    reqs.push(r);
    return handler(r);
  }));
  return reqs;
}

beforeEach(() => {
  setTokenGetter(async () => 't');
  toast.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  toast.clear();
});

describe('AddNannySheet', () => {
  const mount = () =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AddNannySheet open onClose={() => {}} familyId="f1" kids={[leo]} />
      </QueryClientProvider>,
    );

  it('suggests a username from the name and a generated password of at least 10 characters', async () => {
    stub(() => json({}));
    const user = userEvent.setup();
    mount();
    await user.type(screen.getByLabelText(/^name/i), 'Jess Rivera');
    expect(screen.getByLabelText(/username/i)).toHaveValue('jess.rivera');
    expect((screen.getByLabelText(/password/i) as HTMLInputElement).value.length).toBeGreaterThanOrEqual(10);
  });

  it('after save, the credentials card shows username and password once, with Copy and Share', async () => {
    const reqs = stub((r) => (r.method === 'POST' ? json({ userId: 'n1', username: 'jess.rivera', name: 'Jess Rivera' }) : json({})));
    const user = userEvent.setup();
    mount();
    await user.type(screen.getByLabelText(/^name/i), 'Jess Rivera');
    const pw = (screen.getByLabelText(/password/i) as HTMLInputElement).value;
    await user.click(screen.getByRole('button', { name: /^save|add nanny|create/i }));
    expect(await screen.findByText('jess.rivera')).toBeInTheDocument();
    expect(screen.getByText(pw)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Share' })).toBeInTheDocument();
    const post = reqs.find((r) => r.method === 'POST')!;
    expect(post.url).toContain('/families/f1/nannies');
    expect(post.body).toEqual({ name: 'Jess Rivera', username: 'jess.rivera', password: pw, childIds: ['c1'] });
  });
});

describe('NannySignIn', () => {
  const ticketSignIn = vi.fn(async () => ({ getToken: async () => 't' }));
  const ops = { ticketSignIn } as unknown as AuthOps;
  const mount = () =>
    render(
      <MemoryRouter>
        <AuthOpsProvider value={ops}>
          <NannySignIn />
        </AuthOpsProvider>
      </MemoryRouter>,
    );
  beforeEach(() => ticketSignIn.mockClear());

  it('calls the nanny sign-in then signs in with the returned ticket', async () => {
    const reqs = stub(() => json({ ticket: 'tk1' }));
    const user = userEvent.setup();
    mount();
    await user.type(screen.getByLabelText(/username/i), 'Jess.Rivera');
    await user.type(screen.getByLabelText(/password/i), 'secret123');
    await user.click(screen.getByRole('button', { name: /sign in/i }));
    await waitFor(() => expect(ticketSignIn).toHaveBeenCalledWith('tk1'));
    const post = reqs.find((r) => r.url.includes('/nanny/sign-in'))!;
    expect(post.body).toEqual({ username: 'Jess.Rivera', password: 'secret123' });
  });

  it("a wrong password shows \"That username or password isn't right\"", async () => {
    stub(() => json({ error: { code: 'UNAUTHENTICATED', message: 'no' } }, 401));
    const user = userEvent.setup();
    mount();
    await user.type(screen.getByLabelText(/username/i), 'jess.rivera');
    await user.type(screen.getByLabelText(/password/i), 'wrongwrong');
    await user.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByText("That username or password isn't right")).toBeInTheDocument();
    expect(ticketSignIn).not.toHaveBeenCalled();
  });

  it('too many tries asks them to wait', async () => {
    stub(() => json({ error: { code: 'RATE_LIMITED', message: 'x' } }, 429));
    const user = userEvent.setup();
    mount();
    await user.type(screen.getByLabelText(/username/i), 'jess.rivera');
    await user.type(screen.getByLabelText(/password/i), 'wrongwrong');
    await user.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByText('Too many tries. Please wait a few minutes and try again.')).toBeInTheDocument();
  });
});

describe('CaregiversTab nannies', () => {
  it('lists nannies with Reset password and Remove, and keeps the invite as a secondary link', async () => {
    const reqs = stub((r) => {
      if (r.url.includes('/nannies/n1/password')) return json({ ok: true });
      if (r.url.includes('/nannies')) return json({ nannies: [{ userId: 'n1', name: 'Jess Rivera', username: 'jess.rivera', childIds: ['c1'] }] });
      if (r.url.includes('/caregivers')) return json({ home: [] });
      if (r.url.includes('/children')) return json({ children: [leo] });
      return json({});
    });
    const me = { user: { id: 'u1', name: 'Sarah', email: 's@x.com', isDemo: false }, roles: { parent: true, adminOrgs: [], teacherOrgs: [], homeCaregiverFamilies: [] } };
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <SessionProvider me={me}>
            <CaregiversTab />
          </SessionProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Jess Rivera')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nanny has their own email?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Invite Leo's other parent/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reset password for Jess Rivera' }));
    await user.click(screen.getByRole('button', { name: 'Make a new password' }));
    expect(await screen.findByText('jess.rivera')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    expect(reqs.some((r) => r.method === 'POST' && r.url.includes('/nannies/n1/password') && String(r.body?.password).length >= 10)).toBe(true);
  });
});
