/** A refund: RevenueCat sends a CANCELLATION with this reason when support refunds the purchase. */
export const isRefund = (ev: { type?: unknown; cancel_reason?: unknown }): boolean =>
  ev.type === 'CANCELLATION' && ev.cancel_reason === 'CUSTOMER_SUPPORT';

/** The same rule as isRefund, as an SQL condition over revenuecat_event columns (`alias` e.g. 'e.' when joined). */
export const refundSql = (alias = ''): string => `${alias}type = 'CANCELLATION' AND ${alias}cancel_reason = 'CUSTOMER_SUPPORT'`;
