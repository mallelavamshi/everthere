import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CallsAvatars } from '../src/pages/CallsAvatars';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const live = { id: 'c1', startedAt: Date.now() - 125_000, caregiverName: 'Nana Jo', childFirstName: 'Mia', avatarId: 'a1', orgName: 'Sunny Daycare', capMs: 600_000 };
const queue = [
  { id: 'q1', familyId: 'fam1', kind: 'photo_stock', status: 'failed', ageMs: 3_600_000, napsterCompanionId: null, napsterAgentId: null, canRetry: false },
  { id: 'q2', familyId: 'fam2', kind: 'video', status: 'failed', ageMs: 60_000, napsterCompanionId: null, napsterAgentId: null, canRetry: true },
  { id: 'q3', familyId: 'fam3', kind: 'video', status: 'approved', ageMs: 60_000, napsterCompanionId: null, napsterAgentId: 'ag', canRetry: false },
];
const history = { items: [{ id: 'h1', startedAt: 1_700_000_000_000, durationS: 300, costUsd: 0.4, kind: 'demo', endedReason: 'cap', hasSummary: true, flagCount: 1, familyId: 'fam1', orgId: null, avatarId: 'a1' }], nextCursor: null, totals: { calls: 12, minutes: 61.5, costUsd: 3.21 } };

type Call = { url: string; method: string; body: Record<string, unknown> | null };
function setup(opts: { role?: 'owner' | 'support'; liveItems?: unknown[]; path?: string; route?: (c: Call) => Response | undefined } = {}) {
  const calls: Call[] = [];
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const call = { url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : null };
    calls.push(call);
    const custom = opts.route?.(call);
    if (custom) return custom;
    if (url === '/owner-api/me') return json({ email: 's@x.test', role: opts.role ?? 'owner' });
    if (url === '/owner-api/owner/calls/live') return json({ items: opts.liveItems ?? [live] });
    if (url === '/owner-api/owner/avatars/queue') return json({ items: queue });
    if (url.startsWith('/owner-api/owner/calls?')) return json(history);
    if (url.endsWith('/end-all')) return json({ count: 3 });
    if (url.endsWith('/end')) return json({ ended: true });
    return json({ ok: true });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[opts.path ?? '/calls']}>
        <CallsAvatars />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { calls, count: (u: string) => calls.filter((c) => c.url === u).length };
}

async function fillDialog(user: ReturnType<typeof userEvent.setup>, reason: string, typed?: string) {
  const dialog = await screen.findByRole('dialog');
  await user.type(within(dialog).getByLabelText('Why are you doing this?'), reason);
  if (typed !== undefined) await user.type(within(dialog).getByLabelText(/to confirm$/), typed);
  await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
}

describe('Live calls', () => {
  beforeEach(() => vi.useRealTimers());

  it('live list refetches every 15 s', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { count } = setup();
    expect(await screen.findByText('Nana Jo')).toBeInTheDocument();
    expect(count('/owner-api/owner/calls/live')).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_100);
    });
    expect(count('/owner-api/owner/calls/live')).toBe(2);
  });

  it('shows an empty state', async () => {
    setup({ liveItems: [] });
    expect(await screen.findByText('No calls right now.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'End every call' })).not.toBeInTheDocument();
  });

  it('end call needs END', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await user.click(await screen.findByRole('button', { name: 'End call' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Why are you doing this?'), 'Child is upset');
    expect(within(dialog).getByRole('button', { name: 'Confirm' })).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Type END to confirm'), 'END');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('Call ended.')).toBeInTheDocument();
    expect(calls.find((c) => c.url === '/owner-api/owner/calls/c1/end')?.body).toEqual({ reason: 'Child is upset', confirm: 'END' });
  });

  it('end every call confirms with END and says how many ended', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await user.click(await screen.findByRole('button', { name: 'End every call' }));
    await fillDialog(user, 'Emergency stop', 'END');
    expect(await screen.findByText('Ended 3 calls.')).toBeInTheDocument();
    expect(calls.find((c) => c.url === '/owner-api/owner/calls/end-all')?.body).toEqual({ reason: 'Emergency stop', confirm: 'END' });
  });

  it('support cannot end calls or retire avatars', async () => {
    setup({ role: 'support' });
    expect(await screen.findByText('Nana Jo')).toBeInTheDocument();
    await screen.findAllByText('Failed');
    expect(screen.queryByRole('button', { name: 'End call' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'End every call' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retire' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use as a demo avatar' })).not.toBeInTheDocument();
  });
});

describe('Build queue', () => {
  it('retry is disabled with the recordings-gone text when canRetry is false', async () => {
    setup();
    const rows = await screen.findAllByRole('button', { name: 'Retry' });
    expect(rows[0]).toBeDisabled();
    expect(rows[1]).toBeEnabled();
    expect(screen.getAllByText(/The recordings are gone/)).toHaveLength(1);
  });

  it('retry asks for a reason and warns about cost', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await user.click((await screen.findAllByRole('button', { name: 'Retry' }))[1]!);
    expect(await screen.findByText(/costs Napster credit/i)).toBeInTheDocument();
    await fillDialog(user, 'Try once more');
    expect(await screen.findByText('A new build has started.')).toBeInTheDocument();
    expect(calls.find((c) => c.url === '/owner-api/owner/avatars/q2/retry')?.body).toEqual({ reason: 'Try once more' });
  });

  it('retire needs RETIRE', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await user.click((await screen.findAllByRole('button', { name: 'Retire' }))[0]!);
    await fillDialog(user, 'Never use again', 'RETIRE');
    expect(await screen.findByText('Avatar retired.')).toBeInTheDocument();
    expect(calls.find((c) => c.url === '/owner-api/owner/avatars/q1/retire')?.body).toEqual({ reason: 'Never use again', confirm: 'RETIRE' });
  });

  it('demo avatar is offered only on approved avatars, and a duplicate shows the refusal', async () => {
    const user = userEvent.setup();
    setup({
      route: (c) => (c.url === '/owner-api/owner/demo-avatars' ? new Response(JSON.stringify({ error: { code: 'INVALID', message: 'That avatar is already in the demo library.' } }), { status: 400, headers: { 'content-type': 'application/json' } }) : undefined),
    });
    const buttons = await screen.findAllByRole('button', { name: 'Use as a demo avatar' });
    expect(buttons).toHaveLength(1);
    await user.click(buttons[0]!);
    await fillDialog(user, 'Great for demos');
    expect(await screen.findByRole('alert')).toHaveTextContent('That avatar is already in the demo library.');
  });

  it('adding a demo avatar says so', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await user.click(await screen.findByRole('button', { name: 'Use as a demo avatar' }));
    await fillDialog(user, 'Great for demos');
    expect(await screen.findByText('Added to the demo library.')).toBeInTheDocument();
    expect(calls.find((c) => c.url === '/owner-api/owner/demo-avatars')?.body).toEqual({ avatarId: 'q3', reason: 'Great for demos' });
  });
});

describe('Call history', () => {
  it('shows totals and rows in plain words, and filters by days', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    expect(await screen.findByText('12')).toBeInTheDocument();
    expect(screen.getByText('61.5')).toBeInTheDocument();
    expect(screen.getByText('$3.21')).toBeInTheDocument();
    expect(screen.getByText('Daycare demo')).toBeInTheDocument();
    expect(screen.getByText('Reached the time limit')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '7 days' }));
    await screen.findByText('Daycare demo');
    const urls = calls.filter((c) => c.url.startsWith('/owner-api/owner/calls?')).map((c) => c.url);
    expect(urls.length).toBeGreaterThanOrEqual(2);
    const from = Number(new URL(urls.at(-1)!, 'http://x').searchParams.get('from'));
    expect(Date.now() - from).toBeLessThan(7 * 86_400_000 + 60_000);
    expect(Date.now() - from).toBeGreaterThan(6 * 86_400_000);
  });
});
