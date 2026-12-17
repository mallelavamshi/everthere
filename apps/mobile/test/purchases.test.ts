import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Final review I6: Google Play only returns the offers this account may still use, so a free phase on the package's
// default option means the family can still get the free trial. No free phase: no trial copy.
const rc = vi.hoisted(() => ({ getOfferings: vi.fn() }));
vi.mock('@revenuecat/purchases-capacitor', () => ({ Purchases: rc, PRODUCT_CATEGORY: { NON_SUBSCRIPTION: 'NON_SUBSCRIPTION' } }));

import { offerings } from '../src/features/billing/purchases';
import { setTokenGetter } from '../src/lib/api';

const pkg = (id: string, packageType: string, priceString: string, freePhase: unknown) => ({
  identifier: id,
  packageType,
  product: { priceString, defaultOption: freePhase === undefined ? null : { freePhase } },
});
const week = { billingPeriod: { unit: 'WEEK', value: 1, iso8601: 'P1W' } };
const days = (n: number) => ({ billingPeriod: { unit: 'DAY', value: n, iso8601: `P${n}D` } });

beforeEach(() => rc.getOfferings.mockReset());

describe('offerings and the free trial', () => {
  it('an eligible family gets the trial length from the free phase', async () => {
    rc.getOfferings.mockResolvedValue({ current: { availablePackages: [pkg('m', 'MONTHLY', '$39.00', week), pkg('y', 'ANNUAL', '$199.99', days(7))] } });
    const o = await offerings();
    expect(o.monthly).toEqual({ id: 'm', kind: 'monthly', price: '$39.00', freeTrialDays: 7 });
    expect(o.yearly).toEqual({ id: 'y', kind: 'yearly', price: '$199.99', freeTrialDays: 7 });
  });

  it('no free phase (trial used, or not on Google Play) means no trial', async () => {
    rc.getOfferings.mockResolvedValue({ current: { availablePackages: [pkg('m', 'MONTHLY', '$39.00', null), pkg('y', 'ANNUAL', '$199.99', undefined)] } });
    const o = await offerings();
    expect(o.monthly).toEqual({ id: 'm', kind: 'monthly', price: '$39.00', freeTrialDays: null });
    expect(o.yearly?.freeTrialDays).toBeNull();
  });
});

describe('the daycare offering', () => {
  const calls = () => (fetch as ReturnType<typeof vi.fn>).mock.calls.map((c) => `${(c[1] as RequestInit | undefined)?.method ?? 'GET'} ${String(c[0])}`);
  beforeEach(() => {
    setTokenGetter(async () => 't');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows the packages of all.daycare, without the free trial, and reports nothing', async () => {
    rc.getOfferings.mockResolvedValue({
      current: { availablePackages: [pkg('m', 'MONTHLY', '$39.00', week)] },
      all: { daycare: { availablePackages: [pkg('dm', 'MONTHLY', '$39.00', null)] } },
    });
    const o = await offerings('daycare');
    expect(o.monthly).toEqual({ id: 'dm', kind: 'monthly', price: '$39.00', freeTrialDays: null });
    expect(calls()).toHaveLength(0);
  });

  it('when daycare is missing it shows NO plans (never the trial ones) and tells the server, once', async () => {
    rc.getOfferings.mockResolvedValue({ current: { availablePackages: [pkg('m', 'MONTHLY', '$39.00', week)] }, all: {} });
    expect(await offerings('daycare')).toEqual({});
    expect(await offerings('daycare')).toEqual({});
    await vi.waitFor(() => expect(calls().length).toBeGreaterThan(0));
    // The API base comes from the local .env (empty or a full host), so match the method and path only.
    expect(calls().filter((c) => c.endsWith('/api/billing/offering-missing')).map((c) => c.split(' ')[0])).toEqual(['POST']);
  });

  it('the default offering never reports anything', async () => {
    rc.getOfferings.mockResolvedValue({ current: { availablePackages: [pkg('m', 'MONTHLY', '$39.00', week)] }, all: {} });
    await offerings();
    expect(calls()).toHaveLength(0);
  });
});
