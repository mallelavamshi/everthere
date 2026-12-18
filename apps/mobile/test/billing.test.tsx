import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ChildView, MeResponse, UsageView } from '@everthere/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Paywall } from '../src/features/billing/Paywall';
import { UsageScreen } from '../src/features/billing/UsageScreen';
import { usageLines } from '../src/features/billing/billingApi';
import { ProfileSheet } from '../src/shell/ProfileSheet';
import { LiveError } from '../src/live/parts/FullScreens';
import { setTokenGetter } from '../src/lib/api';
import { routeForAlert } from '../src/lib/alertsRoute';

vi.mock('@clerk/react', () => ({ useClerk: () => ({ signOut: async () => {} }) }));

const p = vi.hoisted(() => {
  class BillingUnavailableError extends Error {}
  return {
    BillingUnavailableError,
    configure: vi.fn(async (_id: string) => {}),
    offerings: vi.fn(async () => ({
      monthly: { id: 'm', kind: 'monthly' as const, price: '$39.00', freeTrialDays: 7 as number | null },
      yearly: { id: 'y', kind: 'yearly' as const, price: '$199.99', freeTrialDays: 7 as number | null },
    })),
    buy: vi.fn(async (_id: string) => true),
    buyMinutes: vi.fn(async () => true),
    restore: vi.fn(async () => {}),
  };
});
vi.mock('../src/features/billing/purchases', () => p);

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const leo = { id: 'c1', name: 'Leo', familyId: 'fam1' } as ChildView;
const usage = (o: Partial<UsageView> = {}): UsageView => ({
  status: 'active', includedSeconds: 12000, packSeconds: 0, usedSeconds: 3125, windowStart: 0, windowEnd: Date.UTC(2027, 0, 20, 12), renewsAt: Date.UTC(2027, 0, 20, 12), ...o,
});

let offeringReply: unknown = { offering: 'default' };
function stub(u: UsageView = usage()) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (String(url).endsWith('/children')) return json({ children: [leo] });
    if (String(url).endsWith('/billing/offering')) return offeringReply instanceof Response ? offeringReply : json(offeringReply);
    if (String(url).includes('/usage')) return json(u);
    return json({});
  }));
}
const mount = (ui: React.ReactElement) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );

beforeEach(() => {
  offeringReply = { offering: 'default' };
  setTokenGetter(async () => 't');
  Object.values(p).forEach((f) => typeof f === 'function' && 'mockClear' in f && (f as ReturnType<typeof vi.fn>).mockClear());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Paywall', () => {
  it('paywall uses the daycare offering when the API says daycare', async () => {
    offeringReply = { offering: 'daycare' };
    stub();
    mount(<Paywall />);
    await screen.findByRole('button', { name: /Start|Subscribe/ });
    expect(p.offerings).toHaveBeenCalledWith('daycare');
  });

  it('a daycare family whose plans are missing sees the unavailable message and no purchase button', async () => {
    offeringReply = { offering: 'daycare' };
    p.offerings.mockResolvedValueOnce({} as never);
    stub();
    mount(<Paywall />);
    expect(await screen.findByText("Plans aren't available right now. Please try again in a little while.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Start|Subscribe/ })).toBeNull();
  });

  it('asks for the offering again once when that fails, then shows no plans (never the trial ones) and no purchase button', async () => {
    offeringReply = json({ error: { code: 'INTERNAL', message: 'x' } }, 500);
    stub();
    mount(<Paywall />);
    expect(await screen.findByText("Plans aren't available right now. Please try again in a little while.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Start|Subscribe/ })).toBeNull();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(p.offerings).not.toHaveBeenCalled();
    expect((fetch as ReturnType<typeof vi.fn>).mock.calls.filter((c) => String(c[0]).endsWith('/billing/offering'))).toHaveLength(2);
  });

  it('a network failure on the offering question is treated the same way', async () => {
    stub();
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/billing/offering')) throw new TypeError('Failed to fetch');
      return base(url, init);
    }));
    mount(<Paywall />);
    expect(await screen.findByText("Plans aren't available right now. Please try again in a little while.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Start|Subscribe/ })).toBeNull();
    expect(p.offerings).not.toHaveBeenCalled();
  });

  it('asks for the default offering when the server answers default', async () => {
    stub();
    mount(<Paywall />);
    await screen.findByRole('button', { name: /Start|Subscribe/ });
    expect(p.offerings).toHaveBeenLastCalledWith('default');
  });

  it('a first failure followed by an answer uses that answer', async () => {
    let n = 0;
    stub();
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/billing/offering')) return n++ === 0 ? json({ error: { code: 'INTERNAL', message: 'x' } }, 500) : json({ offering: 'daycare' });
      return base(url, init);
    }));
    mount(<Paywall />);
    await screen.findByRole('button', { name: /Start|Subscribe/ });
    expect(p.offerings).toHaveBeenCalledWith('daycare');
  });

  it('shows both prices, the trial button, the auto-renew text and Terms/Privacy links', async () => {
    stub();
    mount(<Paywall />);
    expect(await screen.findByText(/\$39\.00\/month/, { selector: 'span' })).toBeInTheDocument();
    expect(screen.getByText(/\$199\.99\/year/, { selector: 'span' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start 7-day free trial' })).toBeInTheDocument();
    expect(screen.getByText('Free for 7 days, then $39.00/month. Renews automatically until you cancel in Google Play.')).toBeInTheDocument();
    expect(screen.getByText('About 45 calls a month. Both parents, unlimited kids, up to 3 nannies.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', expect.stringMatching(/terms$/));
    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', expect.stringMatching(/privacy$/));
  });

  it('configures purchases with the family id, and buys the chosen plan', async () => {
    stub();
    const user = userEvent.setup();
    mount(<Paywall />);
    await screen.findByRole('button', { name: 'Start 7-day free trial' });
    expect(p.configure).toHaveBeenCalledWith('fam1');
    await user.click(screen.getByRole('radio', { name: /Yearly/ }));
    await user.click(screen.getByRole('button', { name: 'Start 7-day free trial' }));
    await waitFor(() => expect(p.buy).toHaveBeenCalledWith('y'));
  });

  it('a family that already used the trial sees "Subscribe" and a charge that starts today (final review I6)', async () => {
    stub();
    p.offerings.mockResolvedValueOnce({
      monthly: { id: 'm', kind: 'monthly' as const, price: '$39.00', freeTrialDays: null },
      yearly: { id: 'y', kind: 'yearly' as const, price: '$199.99', freeTrialDays: null },
    });
    const user = userEvent.setup();
    mount(<Paywall />);
    expect(await screen.findByRole('button', { name: 'Subscribe' })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/free|trial/i);
    expect(screen.getByText("You're charged $39.00 today. Renews automatically at $39.00/month until you cancel in Google Play.")).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: /Yearly/ }));
    expect(screen.getByText("You're charged $199.99 today. Renews automatically at $199.99/year until you cancel in Google Play.")).toBeInTheDocument();
  });

  it("says plans aren't available when the store can't be set up", async () => {
    stub();
    p.configure.mockRejectedValueOnce(new p.BillingUnavailableError());
    mount(<Paywall />);
    expect(await screen.findByText("Plans aren't available yet. Please try again later.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start 7-day free trial' })).toBeNull();
  });
});

describe('UsageScreen', () => {
  it('shows minutes used with the refresh date, the pack button, Play link and restore', async () => {
    stub();
    mount(<UsageScreen />);
    expect(await screen.findByText(/52 of 200 minutes used · refreshes Jan 20/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Buy 60 minutes ($7.99)' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Manage in Google Play' })).toHaveAttribute('href', 'https://play.google.com/store/account/subscriptions');
    expect(screen.getByRole('button', { name: 'Restore purchases' })).toBeInTheDocument();
  });

  it('buying minutes goes through the store with the family id', async () => {
    stub();
    const user = userEvent.setup();
    mount(<UsageScreen />);
    await user.click(await screen.findByRole('button', { name: 'Buy 60 minutes ($7.99)' }));
    await waitFor(() => expect(p.buyMinutes).toHaveBeenCalled());
    expect(p.configure).toHaveBeenCalledWith('fam1');
  });

  it('usage lines: trial, extra minutes, cancelled', () => {
    expect(usageLines(usage({ status: 'trial', includedSeconds: 1800, usedSeconds: 659 }))).toEqual(['10 of 30 trial minutes used']);
    expect(usageLines(usage({ packSeconds: 3600 }))[1]).toBe('+ 60 extra minutes');
    const c = usageLines(usage({ status: 'cancelled', renewsAt: Date.UTC(2027, 5, 3, 12) }));
    expect(c[c.length - 1]).toBe('Your plan ends Jun 3.');
  });

  it('no screen text mentions RevenueCat', async () => {
    stub();
    const a = mount(<UsageScreen />);
    await screen.findByText(/minutes used/);
    expect(document.body.textContent).not.toMatch(/revenuecat/i);
    a.unmount();
    mount(<Paywall />);
    await screen.findByRole('button', { name: 'Start 7-day free trial' });
    expect(document.body.textContent).not.toMatch(/revenuecat/i);
  });
});

describe('call-start plan errors', () => {
  const view = (code: string, mode: 'test' | 'child') =>
    mount(<LiveError code={code} mode={mode} childName="Mia" parentTitle="Mom" onRetry={() => {}} onBack={() => {}} />);

  it('a nanny is told to ask the parent to add minutes, and to start the plan', () => {
    view('OUT_OF_MINUTES', 'child');
    expect(screen.getByText("Ask Mia's parent to add minutes")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /buy 60/i })).toBeNull();
  });

  it('a nanny sees "Ask Mia\'s parent to start the plan" on NO_SUBSCRIPTION', () => {
    view('NO_SUBSCRIPTION', 'child');
    expect(screen.getByText("Ask Mia's parent to start the plan")).toBeInTheDocument();
  });

  it('a parent sees the buy sheet on OUT_OF_MINUTES', async () => {
    stub();
    view('OUT_OF_MINUTES', 'test');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Buy 60 minutes ($7.99)' })).toBeInTheDocument();
  });

  it('a parent is offered the plans on NO_SUBSCRIPTION when billing is on', () => {
    vi.stubEnv('VITE_BILLING_ENABLED', '1');
    view('NO_SUBSCRIPTION', 'test');
    expect(screen.getByRole('button', { name: 'See plans' })).toBeInTheDocument();
  });
});

describe('parents can fix a plan problem wherever they hit it (final review I7)', () => {
  const view = (code: string, audience?: 'parent' | 'nanny') =>
    mount(<LiveError code={code} mode="child" audience={audience} childName="Mia" parentTitle="Mom" onRetry={() => {}} onBack={() => {}} />);

  it("a parent's own call to their child that is out of minutes opens the buy sheet", async () => {
    stub();
    view('OUT_OF_MINUTES', 'parent');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Buy 60 minutes ($7.99)' })).toBeInTheDocument();
    expect(screen.queryByText(/Ask Mia's parent/)).toBeNull();
  });

  it("a parent's own call without a plan offers the plans", () => {
    vi.stubEnv('VITE_BILLING_ENABLED', '1');
    view('NO_SUBSCRIPTION', 'parent');
    expect(screen.getByRole('button', { name: 'See plans' })).toBeInTheDocument();
  });

  it('a nanny still only gets the ask-the-parent copy', () => {
    view('OUT_OF_MINUTES', 'nanny');
    expect(screen.getByText("Ask Mia's parent to add minutes")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /buy 60/i })).toBeNull();
  });

  it('the Plan screen opens the buy sheet when a "minutes used up" alert sends the parent there', async () => {
    stub();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/parent/plan?buy=1']}>
          <UsageScreen />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('dialog', { name: 'Add call minutes' })).toBeInTheDocument();
  });

  it('"minutes used up" and "plan needed" alerts open the Plan screen (buy sheet for minutes)', () => {
    vi.stubEnv('VITE_BILLING_ENABLED', '1');
    expect(routeForAlert('minutes', 'fam1:1')).toBe('/parent/plan?buy=1');
    expect(routeForAlert('plan', 'fam1:1')).toBe('/parent/plan');
  });
});

describe('Plan entry in the profile sheet', () => {
  const me = (parent: boolean): MeResponse => ({
    user: { id: 'u', name: 'Kim Lee', email: 'k@e.com', isDemo: false },
    roles: { parent, adminOrgs: [], teacherOrgs: [], homeCaregiverFamilies: [] },
  });
  const sheet = (m: MeResponse) => mount(<ProfileSheet open onClose={() => {}} me={m} onSwitchRole={() => {}} />);

  it('is hidden in a build without billing', () => {
    sheet(me(true));
    expect(screen.queryByRole('button', { name: 'Plan' })).toBeNull();
  });
  it('shows for parents when billing is on, not for others', () => {
    vi.stubEnv('VITE_BILLING_ENABLED', '1');
    const a = sheet(me(true));
    expect(screen.getByRole('button', { name: 'Plan' })).toBeInTheDocument();
    a.unmount();
    sheet(me(false));
    expect(screen.queryByRole('button', { name: 'Plan' })).toBeNull();
  });
});
