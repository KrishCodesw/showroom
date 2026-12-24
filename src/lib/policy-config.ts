/**
 * Policy facts that only the business can confirm.
 *
 * `null` means TO CONFIRM: pages render a visible "To confirm" marker instead
 * of guessing a fee, window, timeline or legal term. Replace a `null` with a
 * plain string (for example "Free above ₹5,000") once the team confirms it.
 */
export const POLICY_FACTS = {
  effectiveDate: null,
  shippingCharges: null,
  shippingTimeline: null,
  shippingCoverage: null,
  shippingTracking: null,
  damageClaimWindow: null,
  returnWindow: null,
  returnConditions: null,
  refundTimeline: null,
  refundMethod: null,
  jurisdiction: null,
  privacyRetention: null,
} as const satisfies Record<string, string | null>;

export type PolicyFactKey = keyof typeof POLICY_FACTS;
export type PolicyFactValue = (typeof POLICY_FACTS)[PolicyFactKey];
