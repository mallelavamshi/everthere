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
  { id: 'q2', familyId: 'fam2', kind: 'video', status: 'failed', ageMs: 60_000, napsterCompanionId: 'comp-77', napsterAgentId: 'agent-88', canRetry: true },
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
    if (url === '/owner-api/owner/daycares') return json({ daycares: [{ id: 'org1', name: 'Sunny Daycare' }, { id: 'org2', name: 'Moon Daycare' }] });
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
    expect(screen.queryByText('comp-77')).not.toBeInTheDocument();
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

  it('owners see the avatar service ids and a hint about demo avatars', async () => {
    setup();
    expect(await screen.findByText('comp-77')).toBeInTheDocument();
    expect(screen.getByText('agent-88')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy agent id' })).toBeInTheDocument();
    expect(screen.getByText(/open the family that made it/)).toBeInTheDocument();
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

  const lastHistoryUrl = (calls: { url: string }[]) => new URL(calls.filter((c) => c.url.startsWith('/owner-api/owner/calls?')).at(-1)!.url, 'http://x').searchParams;

  it('chips show the name from the address, and clearing removes both parameters', async () => {
    const user = userEvent.setup();
    const { calls } = setup({ path: "/calls?family=fam1&familyName=Kid's%20family&avatar=av1&avatarName=Video%20(Mum)" });
    expect(await screen.findByText("Family: Kid's family")).toBeInTheDocument();
    expect(screen.getByText('Avatar: Video (Mum)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Stop filtering by this family' }));
    expect(screen.queryByText(/Kid's family/)).not.toBeInTheDocument();
    expect(screen.getByText('Avatar: Video (Mum)')).toBeInTheDocument();
    expect(calls.length).toBeGreaterThan(0);
  });

  it('the daycare select sends orgId', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await screen.findByText('Daycare demo');
    await user.selectOptions(await screen.findByLabelText('Daycare'), 'Moon Daycare');
    await screen.findByText('Daycare demo');
    expect(lastHistoryUrl(calls).get('orgId')).toBe('org2');
  });

  it('family and avatar chips send their filters and clearing removes them', async () => {
    const user = userEvent.setup();
    const { calls } = setup({ path: '/calls?family=fam12345-aaaa&avatar=av123456-bbbb' });
    await screen.findByText('Daycare demo');
    const q = lastHistoryUrl(calls);
    expect(q.get('familyId')).toBe('fam12345-aaaa');
    expect(q.get('avatarId')).toBe('av123456-bbbb');
    expect(screen.getByText('Family: fam12345')).toBeInTheDocument();
    expect(screen.getByText('Avatar: av123456')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Stop filtering by this family' }));
    await user.click(await screen.findByRole('button', { name: 'Stop filtering by this avatar' }));
    await screen.findByText('Daycare demo');
    await vi.waitFor(() => {
      const u = lastHistoryUrl(calls);
      expect(u.get('familyId')).toBeNull();
      expect(u.get('avatarId')).toBeNull();
    });
    expect(screen.queryByText(/Family: /)).not.toBeInTheDocument();
  });
});

describe('Running for', () => {
  it('ticks every second', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setup();
    await screen.findByText('Nana Jo');
    const before = screen.getByText(/of 10 min/).textContent;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(screen.getByText(/of 10 min/).textContent).not.toBe(before);
  });
});
