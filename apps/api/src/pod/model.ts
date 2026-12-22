/**
 * Phase 20 (P1_1): which fulfilment model a pod payload describes. ADDITIVE metadata only; `simulated: true` is unchanged.
 * Today every pod is a SIMULATED campus partner shop (seeded data, no real stock, no Swiggy/Instamart call).
 * The Swiggy-controlled micro-dark-store is a PROPOSAL for the pilot and is not live, so payloads say so explicitly.
 */
export const FULFILMENT_MODEL = {
  current: 'SIMULATED_PARTNER_SHOP',
  currentLabel: 'Simulated campus partner shop',
  proposed: 'SWIGGY_MICRO_DARK_STORE',
  proposedLabel: 'Proposed Swiggy-controlled micro-dark-store (not live)',
  live: false,
  note: 'Demo fulfilment runs through a simulated partner shop. A Swiggy-controlled micro-dark-store is a pilot proposal, not an operating service.',
} as const;
export type FulfilmentModel = typeof FULFILMENT_MODEL;
