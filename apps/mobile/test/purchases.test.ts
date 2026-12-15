import { beforeEach, describe, expect, it, vi } from 'vitest';

// Final review I6: Google Play only returns the offers this account may still use, so a free phase on the package's
// default option means the family can still get the free trial. No free phase: no trial copy.
const rc = vi.hoisted(() => ({ getOfferings: vi.fn() }));
vi.mock('@revenuecat/purchases-capacitor', () => ({ Purchases: rc, PRODUCT_CATEGORY: { NON_SUBSCRIPTION: 'NON_SUBSCRIPTION' } }));

import { offerings } from '../src/features/billing/purchases';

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
