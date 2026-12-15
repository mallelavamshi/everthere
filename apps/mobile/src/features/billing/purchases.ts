import { api } from '../../lib/api';
import { Purchases, PRODUCT_CATEGORY, type Period, type PurchasesPackage, type PurchasesStoreProduct } from '@revenuecat/purchases-capacitor';

/**
 * The only file that imports the store SDK, so tests mock this one module.
 * The store customer id is always the family id: the server learns about purchases by webhook, keyed on it.
 */

export type PlanKind = 'monthly' | 'yearly';
export interface PlanOption {
  /** Pass to buy(). */
  id: string;
  kind: PlanKind;
  /** The store's own formatted price, e.g. "$39.00". */
  price: string;
  /**
   * Days of free trial this family can still get on this plan, or null for none. Google Play returns only the offers
   * the account is eligible for, and buying the package uses its default option, so a free phase there is the truth.
   * 0 when there is a free phase of a length we don't word in days (still a trial, without a number).
   */
  freeTrialDays: number | null;
}
export interface Offerings {
  monthly?: PlanOption;
  yearly?: PlanOption;
}

/** Thrown when the store key is missing or the store can't be reached; the screens show "Plans aren't available yet". */
export class BillingUnavailableError extends Error {
  constructor(message = 'Billing is not available') {
    super(message);
    this.name = 'BillingUnavailableError';
  }
}

export const MINUTES_PRODUCT_ID = 'minutes_60';

let configuredFor: string | null = null;
const packages = new Map<string, PurchasesPackage>();
let minutesProduct: PurchasesStoreProduct | null = null;

const apiKey = () => (import.meta.env.VITE_REVENUECAT_ANDROID_KEY ?? '').trim();

export const billingConfigured = () => apiKey().length > 0;

/** Sets up the store for this family. Safe to call again; switching family logs the new one in. */
export async function configure(familyId: string): Promise<void> {
  const key = apiKey();
  if (!key) throw new BillingUnavailableError('No store key');
  if (configuredFor === familyId) return;
  try {
    if (configuredFor === null) await Purchases.configure({ apiKey: key, appUserID: familyId });
    else await Purchases.logIn({ appUserID: familyId });
    configuredFor = familyId;
  } catch (err) {
    throw new BillingUnavailableError(err instanceof Error ? err.message : undefined);
  }
}

const periodDays = (p: Period | null | undefined): number => {
  if (!p) return 0;
  if (p.unit === 'DAY') return p.value;
  if (p.unit === 'WEEK') return p.value * 7;
  return 0;
};

/** The free trial the store will actually give on this package (see PlanOption.freeTrialDays). */
function freeTrialDays(p: PurchasesPackage): number | null {
  const free = p.product.defaultOption?.freePhase;
  return free ? periodDays(free.billingPeriod) : null;
}

export type OfferingId = 'default' | 'daycare';

/** Told the server once per app launch that the store has no `daycare` offering (it shows on the health page). */
let reportedMissing = false;

/**
 * The plans to show. `daycare` (families who joined through a daycare invite: no free trial) is looked up by id.
 * If the store doesn't have it, the server is told once and NO plans come back: falling back to `current` would sell
 * that family the free trial they are not meant to get.
 */
export async function offerings(offering: OfferingId = 'default'): Promise<Offerings> {
  try {
    const all = await Purchases.getOfferings();
    let chosen = all.current;
    if (offering === 'daycare') {
      chosen = all.all?.daycare ?? null;
      if (!chosen && !reportedMissing) {
        reportedMissing = true;
        void api('/billing/offering-missing', { method: 'POST' }).catch(() => {});
      }
    }
    const list = chosen?.availablePackages ?? [];
    const out: Offerings = {};
    for (const p of list) {
      const kind: PlanKind | null = p.packageType === 'MONTHLY' ? 'monthly' : p.packageType === 'ANNUAL' ? 'yearly' : null;
      if (!kind) continue;
      packages.set(p.identifier, p);
      out[kind] = { id: p.identifier, kind, price: p.product.priceString, freeTrialDays: freeTrialDays(p) };
    }
    return out;
  } catch (err) {
    throw new BillingUnavailableError(err instanceof Error ? err.message : undefined);
  }
}

function cancelled(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { userCancelled?: boolean }).userCancelled === true;
}

/** Runs a purchase; resolves false when the person backed out of the store sheet, true once bought. */
async function purchase(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (err) {
    if (cancelled(err)) return false;
    throw err;
  }
}

export async function buy(packageId: string): Promise<boolean> {
  const aPackage = packages.get(packageId);
  if (!aPackage) throw new BillingUnavailableError('Unknown plan');
  return purchase(() => Purchases.purchasePackage({ aPackage }));
}

export async function buyMinutes(): Promise<boolean> {
  if (!minutesProduct) {
    const { products } = await Purchases.getProducts({ productIdentifiers: [MINUTES_PRODUCT_ID], type: PRODUCT_CATEGORY.NON_SUBSCRIPTION });
    minutesProduct = products[0] ?? null;
  }
  const product = minutesProduct;
  if (!product) throw new BillingUnavailableError('Minutes pack not found');
  return purchase(() => Purchases.purchaseStoreProduct({ product }));
}

export async function restore(): Promise<void> {
  await Purchases.restorePurchases();
}
