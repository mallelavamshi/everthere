/** Prices behind the owner console's revenue estimates. One place, so a price change moves every estimate. */
export const PRICES = {
  /** The monthly plan, in US dollars. */
  planUsd: 39,
  /** One 60-minute pack, in US dollars. */
  packUsd: 7.99,
  /** Google's cut of each sale (a share, 0.15 = 15%). */
  storeShare: 0.15,
} as const;
