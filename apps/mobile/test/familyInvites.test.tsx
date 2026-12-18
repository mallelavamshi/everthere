import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { FamilyInviteView, MeResponse } from '@everthere/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminRoutes } from '../src/features/admin/AdminRoutes';
import { FamilyInvites, statusChip } from '../src/features/admin/FamilyInvites';
import { InviteFamilySheet } from '../src/features/admin/InviteFamilySheet';
import { SessionProvider } from '../src/shell/SessionContext';
import { Toaster } from '../src/ui';

vi.mock('@clerk/react', () => ({ useClerk: () => ({ signOut: async () => {} }), useAuth: () => ({ getToken: async () => 't' }) }));

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const ROOMS = [
  { id: 'cl1', orgId: 'o1', name: 'Butterflies', emoji: null, assetKey: 'classroom.butterflies', staffUserIds: [] },
  { id: 'cl2', orgId: 'o1', name: 'Owls', emoji: '🦉', assetKey: null, staffUserIds: [] },
];
const NOW = Date.now();
const inv = (id: string, status: FamilyInviteView['status'], over: Partial<FamilyInviteView> = {}): FamilyInviteView => ({
  id, emailMasked: `${id[0]}•••@gmail.com`, childName: `Kid ${id}`, classroomId: 'cl1', status, sentAt: NOW - 864e5, expiresAt: NOW + 29 * 864e5, ...over,
});

type Call = { method: string; path: string; body?: any };
let calls: Call[] = [];
let invites: FamilyInviteView[] = [];
let inviteMode: 'email' | 'code' | undefined;
let orgStatus = 'approved';
let failWith: { code: string; message: string; status: number } | null = null;

beforeEach(() => {
  calls = [];
  invites = [];
  inviteMode = undefined;
  orgStatus = 'approved';
  failWith = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = (init.method ?? 'GET').toUpperCase();
      const path = new URL(String(url), 'http://x').pathname.replace(/^.*\/api/, '');
      calls.push({ method, path, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
      if (method !== 'GET' && failWith) return json({ error: { code: failWith.code, message: failWith.message } }, failWith.status);
      if (method === 'POST' && path === '/orgs/o1/family-invites') return json({ invite: inv('new', 'sent', { emailMasked: 'p•••@gmail.com' }) }, 201);
      if (method === 'POST' && /^\/family-invites\/[^/]+\/resend$/.test(path)) return json({ invite: inv('a', 'sent') });
      if (method === 'PUT' && /^\/family-invites\/[^/]+\/email$/.test(path)) return json({ invite: inv('z', 'sent', { emailMasked: 'n•••@x.co' }) });
      if (method === 'POST' && /^\/family-invites\/[^/]+\/cancel$/.test(path)) return json({ invite: inv('a', 'cancelled') });
      if (path === '/orgs/o1/family-invites') return json(invites);
      if (path === '/orgs/o1/classrooms') return json({ classrooms: ROOMS });
      if (path === '/orgs/o1/enrollments') return json({ enrollments: [] });
      if (path === '/orgs/o1/roster') return json({ tiles: [] });
      if (path === '/orgs/o1') return json({ id: 'o1', name: 'Little Acorns', address: null, timezone: 'America/New_York', logoKey: null, logoUrl: null, status: orgStatus, rejectedReason: null, role: 'admin', ...(inviteMode ? { inviteMode } : {}) });
      return json({});
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={client()}>{ui}<Toaster /></QueryClientProvider>);
const me: MeResponse = {
  user: { id: 'u1', name: 'Dana', email: 'd@x.com', isDemo: false },
  roles: { parent: false, adminOrgs: [{ id: 'o1', name: 'Little Acorns' }], teacherOrgs: [], homeCaregiverFamilies: [] },
};
const mountAdmin = () =>
  render(
    <QueryClientProvider client={client()}>
      <MemoryRouter initialEntries={['/admin/enrollments']}>
        <SessionProvider me={me}>
          <Routes>
            <Route path="/admin/*" element={<AdminRoutes />} />
          </Routes>
        </SessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe('InviteFamilySheet', () => {
  it('sending posts email, child and classroom', async () => {
    const user = userEvent.setup();
    wrap(<InviteFamilySheet open onClose={() => {}} orgId="o1" classrooms={ROOMS} />);
    const send = screen.getByRole('button', { name: 'Send invite' });
    expect(send).toBeDisabled();
    await user.type(screen.getByLabelText('Parent’s email'), '  Parent@Gmail.com ');
    await user.type(screen.getByLabelText('Child’s name'), ' Mia ');
    expect(send).toBeDisabled(); // no classroom yet
    await user.click(screen.getByRole('radio', { name: 'Owls' }));
    await user.click(send);
    expect(await screen.findByText('Invite sent to p•••@gmail.com')).toBeInTheDocument();
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.path).toBe('/orgs/o1/family-invites');
    expect(post.body).toEqual({ email: 'parent@gmail.com', childName: 'Mia', classroomId: 'cl2' });
  });

  it('does not send an address that is not an email', async () => {
    const user = userEvent.setup();
    wrap(<InviteFamilySheet open onClose={() => {}} orgId="o1" classrooms={ROOMS} />);
    await user.type(screen.getByLabelText('Parent’s email'), 'not an email');
    await user.type(screen.getByLabelText('Child’s name'), 'Mia');
    await user.click(screen.getByRole('radio', { name: 'Owls' }));
    expect(screen.getByRole('button', { name: 'Send invite' })).toBeDisabled();
  });

  it('says to add a classroom first when there are none', () => {
    wrap(<InviteFamilySheet open onClose={() => {}} orgId="o1" classrooms={[]} />);
    expect(screen.getByText('Add a classroom first.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Parent’s email')).toBeNull();
  });

  it.each([
    ['email: Invalid email', 'INVALID', 'Check the email address and try again.'],
    ['classroomId: Required', 'INVALID', "That classroom isn't available any more. Pick another one."],
    ['Invalid JSON body', 'INVALID', 'Something went wrong. Please try again.'],
    ['childName: String must contain at least 1 character(s)', 'INVALID', 'Something went wrong. Please try again.'],
  ])('never shows technical text: "%s"', async (message, code, shown) => {
    failWith = { code, message, status: 400 };
    const user = userEvent.setup();
    wrap(<InviteFamilySheet open onClose={() => {}} orgId="o1" classrooms={ROOMS} />);
    await user.type(screen.getByLabelText('Parent’s email'), 'p@x.co');
    await user.type(screen.getByLabelText('Child’s name'), 'Mia');
    await user.click(screen.getByRole('radio', { name: 'Owls' }));
    await user.click(screen.getByRole('button', { name: 'Send invite' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(new RegExp(`^${shown.replace(/[.?]/g, '\\$&')}$`));
    // Editing a field clears the message.
    await user.type(screen.getByLabelText('Child’s name'), 'x');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the server message when the daily limit is reached', async () => {
    failWith = { code: 'RATE_LIMITED', message: "You've sent a lot of invites today. Please try again tomorrow.", status: 429 };
    const user = userEvent.setup();
    wrap(<InviteFamilySheet open onClose={() => {}} orgId="o1" classrooms={ROOMS} />);
    await user.type(screen.getByLabelText('Parent’s email'), 'p@x.co');
    await user.type(screen.getByLabelText('Child’s name'), 'Mia');
    await user.click(screen.getByRole('radio', { name: 'Owls' }));
    await user.click(screen.getByRole('button', { name: 'Send invite' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("You've sent a lot of invites today. Please try again tomorrow.");
  });
});

describe('FamilyInvites', () => {
  it('list shows "Joined, plan not started" for joined, and Paying for a paying family', async () => {
    invites = [
      inv('a', 'sent'),
      inv('b', 'opened'),
      inv('c', 'joined', { paying: false }),
      inv('d', 'joined', { paying: true }),
      inv('e', 'expired'),
      inv('f', 'declined'),
    ];
    wrap(<FamilyInvites orgId="o1" classrooms={ROOMS} />);
    const row = async (n: string) => await screen.findByRole('listitem', { name: new RegExp(`Kid ${n}`) });
    expect(within(await row('a')).getByText('Sent')).toBeInTheDocument();
    expect(within(await row('b')).getByText('Opened')).toBeInTheDocument();
    expect(within(await row('c')).getByText('Joined, plan not started')).toBeInTheDocument();
    expect(within(await row('d')).getByText('Paying')).toBeInTheDocument();
    expect(within(await row('e')).getByText('Expired')).toBeInTheDocument();
    expect(within(await row('f')).getByText("They said it wasn't for them")).toBeInTheDocument();
    expect(statusChip({ status: 'cancelled' }).text).not.toBe('Expired');
    // Joined and declined invites have no actions; open and expired ones do.
    expect(within(await row('c')).queryByRole('button')).toBeNull();
    expect(within(await row('f')).queryByRole('button')).toBeNull();
    expect(within(await row('e')).getByRole('button', { name: /Resend/ })).toBeInTheDocument();
    expect(within(await row('a')).getByText('Butterflies · a•••@gmail.com')).toBeInTheDocument();
  });

  it('resend posts to the invite and says where it went', async () => {
    invites = [inv('a', 'sent')];
    const user = userEvent.setup();
    wrap(<FamilyInvites orgId="o1" classrooms={ROOMS} />);
    await user.click(await screen.findByRole('button', { name: 'Resend invite for Kid a' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === '/family-invites/a/resend')).toBe(true));
    expect(await screen.findByText('Invite sent to a•••@gmail.com')).toBeInTheDocument();
  });

  it('shows the server message when resends run out', async () => {
    invites = [inv('a', 'sent')];
    failWith = { code: 'INVALID', message: "That's enough resends for this invite. Try changing the email instead.", status: 400 };
    const user = userEvent.setup();
    wrap(<FamilyInvites orgId="o1" classrooms={ROOMS} />);
    await user.click(await screen.findByRole('button', { name: 'Resend invite for Kid a' }));
    expect(await screen.findByText("That's enough resends for this invite. Try changing the email instead.")).toBeInTheDocument();
  });

  it('fix email puts the new address', async () => {
    invites = [inv('a', 'opened')];
    const user = userEvent.setup();
    wrap(<FamilyInvites orgId="o1" classrooms={ROOMS} />);
    await user.click(await screen.findByRole('button', { name: 'Fix email for Kid a' }));
    await user.type(await screen.findByLabelText('Correct email'), ' New@X.co ');
    await user.click(screen.getByRole('button', { name: 'Send to this email' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.path).toBe('/family-invites/a/email');
    expect(put.body).toEqual({ email: 'new@x.co' });
    expect(await screen.findByText('Invite sent to n•••@x.co')).toBeInTheDocument();
  });

  it('cancel asks first, then cancels', async () => {
    invites = [inv('a', 'sent')];
    const user = userEvent.setup();
    wrap(<FamilyInvites orgId="o1" classrooms={ROOMS} />);
    await user.click(await screen.findByRole('button', { name: 'Cancel invite for Kid a' }));
    expect(await screen.findByText('Cancel this invite?')).toBeInTheDocument();
    expect(calls.some((c) => c.path.endsWith('/cancel'))).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Yes, cancel it' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === '/family-invites/a/cancel')).toBe(true));
  });

  it('has no actions when the daycare is not approved', async () => {
    invites = [inv('a', 'sent')];
    wrap(<FamilyInvites orgId="o1" classrooms={ROOMS} canManage={false} />);
    const row = await screen.findByRole('listitem', { name: /Kid a/ });
    expect(within(row).queryByRole('button')).toBeNull();
  });
});

describe('Enrollments sheet choice', () => {
  it('hackathon build still shows the code sheet', async () => {
    vi.stubEnv('VITE_DEMO_ENABLED', '1');
    const user = userEvent.setup();
    mountAdmin();
    await user.click(await screen.findByRole('button', { name: 'Enroll a child' }));
    expect(await screen.findByRole('button', { name: 'Create invite' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Parent’s email')).toBeNull();
  });

  it('hides "Invite a family" until the daycare is approved', async () => {
    inviteMode = 'email';
    orgStatus = 'pending';
    mountAdmin();
    await screen.findByText(/Waiting for approval/);
    expect(screen.queryByRole('button', { name: 'Invite a family' })).toBeNull();
  });

  it('the daycare\'s own inviteMode "code" beats a production build', async () => {
    vi.stubEnv('VITE_DEMO_ENABLED', '0');
    inviteMode = 'code';
    mountAdmin();
    expect((await screen.findAllByRole('button', { name: 'Enroll a child' })).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Invite a family' })).toBeNull();
  });

  it('a daycare that invites by email gets the email form and the invites list', async () => {
    inviteMode = 'email';
    invites = [inv('a', 'sent')];
    const user = userEvent.setup();
    mountAdmin();
    expect(await screen.findByRole('listitem', { name: /Kid a/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Invite a family' }));
    expect(await screen.findByLabelText('Parent’s email')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create invite' })).toBeNull();
  });

  it('the production build falls back to email when the daycare does not say', async () => {
    vi.stubEnv('VITE_DEMO_ENABLED', '0');
    const user = userEvent.setup();
    mountAdmin();
    await user.click(await screen.findByRole('button', { name: 'Invite a family' }));
    expect(await screen.findByLabelText('Parent’s email')).toBeInTheDocument();
  });
});
