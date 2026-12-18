import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Privacy } from '../src/pages/Privacy';

afterEach(() => vi.unstubAllGlobals());

type Call = { url: string; method: string; body: Record<string, unknown> | null };
const DAY = 86_400_000;
const requests: Record<string, unknown>[] = [
  { id: 'r1', receivedAt: Date.now() - 40 * DAY, channel: 'email', requesterEmail: 'mum@x.test', familyId: 'fam1', status: 'open', dueAt: Date.now() - 10 * DAY, completedAt: null, note: null, overdue: true },
  { id: 'r2', receivedAt: Date.now() - 2 * DAY, channel: 'other', requesterEmail: 'dad@x.test', familyId: null, status: 'open', dueAt: Date.now() + 28 * DAY, completedAt: null, note: null, overdue: false },
];
const cleanup = {
  dueRaw: 5, overdueRaw: 2, lastRun: { at: Date.now() - 3600_000, ok: true },
  candidates: [
    { key: 'raw/a', reason: 'upload never used', size: 2048, foundAt: 1_700_000_000_000 },
    { key: 'raw/b', reason: 'avatar failed', size: null, foundAt: 1_700_000_000_000 },
    { key: 'raw/c', reason: 'avatar never approved', size: 10, foundAt: 1_700_000_000_000 },
  ],
};

function setup() {
  const calls: Call[] = [];
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : null });
    if (url === '/owner-api/owner/privacy/consent') return json({ required: true, families: [{ familyId: 'fam9', createdAt: 1_700_000_000_000, children: 1, parents: [{ id: 'u1', email: 'p@x.test', parentConsentAt: null }], avatars: [] }] });
    if (url === '/owner-api/owner/deletion-requests' && (init?.method ?? 'GET') === 'GET') return json({ requests });
    if (url === '/owner-api/owner/cleanup') return json(cleanup);
    if (url === '/owner-api/owner/cleanup/delete') return json({ deleted: 2, skipped: 0 });
    return json({ ok: true });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <Privacy />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { calls };
}

describe('Privacy', () => {
  it('lists families missing consent with a link', async () => {
    setup();
    const link = await screen.findByRole('link', { name: 'Open family' });
    expect(link).toHaveAttribute('href', '/families/fam9');
  });

  it('shows overdue in words', async () => {
    setup();
    const overdue = await screen.findByText('Overdue');
    expect(overdue).toHaveClass('bad');
    expect(screen.getAllByText('Overdue')).toHaveLength(1);
  });

  it('carry out needs DELETE and the email', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await screen.findByText('mum@x.test');
    await user.click(screen.getByRole('button', { name: 'Carry out request from mum@x.test' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Why are you doing this?'), 'parent asked by email');
    const confirm = within(dialog).getByRole('button', { name: 'Confirm' });
    const typed = within(dialog).getByLabelText('Type DELETE mum@x.test to confirm');
    await user.type(typed, 'DELETE');
    expect(confirm).toBeDisabled();
    await user.type(typed, ' mum@x.test');
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await screen.findByText('Their data has been deleted.');
    const post = calls.find((c) => c.url === '/owner-api/owner/deletion-requests/r1/carry-out');
    expect(post?.body).toEqual({ reason: 'parent asked by email', confirm: 'DELETE mum@x.test' });
  });

  it('refusing needs a reason only', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await screen.findByText('dad@x.test');
    await user.click(screen.getByRole('button', { name: 'Refuse request from dad@x.test' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Why are you doing this?'), 'not the account holder');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await screen.findByText('Request turned down.');
    expect(calls.find((c) => c.url.endsWith('/r2/refuse'))?.body).toEqual({ reason: 'not the account holder' });
  });

  it('an open request with no email can still be refused, not carried out', async () => {
    const user = userEvent.setup();
    requests.push({ id: 'r3', receivedAt: Date.now(), channel: 'other', requesterEmail: null, familyId: null, status: 'open', dueAt: Date.now() + DAY, completedAt: null, note: null, overdue: false });
    try {
      setup();
      await user.click(await screen.findByRole('button', { name: 'Refuse request from unknown sender' }));
      expect(screen.queryByRole('button', { name: /Carry out request from unknown/ })).toBeNull();
    } finally {
      requests.pop();
    }
  });

  it('logs a request from an email', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await screen.findByText('mum@x.test');
    await user.type(screen.getByLabelText('Their email'), 'Kid@X.test');
    await user.click(screen.getByRole('button', { name: 'Log request' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Why are you doing this?'), 'they emailed us');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    const post = calls.find((c) => c.url === '/owner-api/owner/deletion-requests' && c.method === 'POST');
    expect(post?.body).toMatchObject({ requesterEmail: 'Kid@X.test', channel: 'email', reason: 'they emailed us' });
    expect(typeof post?.body?.receivedAt).toBe('number');
  });

  it('cleanup delete sends only the checked keys', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await screen.findByText('Upload never used');
    const del = screen.getByRole('button', { name: 'Delete these' });
    expect(del).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: 'Select raw/a' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select raw/c' }));
    expect(del).toBeEnabled();
    await user.click(del);
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Why are you doing this?'), 'tidy up old files');
    await user.type(within(dialog).getByLabelText('Type DELETE to confirm'), 'delete');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await screen.findByText(/Deleted 2 files/);
    const post = calls.find((c) => c.url === '/owner-api/owner/cleanup/delete');
    expect(post?.body).toEqual({ keys: ['raw/a', 'raw/c'], reason: 'tidy up old files', confirm: 'delete' });
  });

  it('select all checks every candidate', async () => {
    const user = userEvent.setup();
    setup();
    await screen.findByText('Upload never used');
    await user.click(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(screen.getAllByRole('checkbox', { checked: true })).toHaveLength(4);
    expect(screen.getByText('Due: 5')).toBeInTheDocument();
  });
});
