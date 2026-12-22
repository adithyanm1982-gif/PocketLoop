/**
 * Restaurant clusters (Phase 19, P0_2). Restaurants that one rider can collect from in a single run share a cluster,
 * so students ordering from DIFFERENT restaurants of the same cluster can fill ONE pool.
 * SIMULATED mapping (campus geography is an assumption, not Swiggy data); a product owner should confirm it before any pilot.
 * Cart validation stays per restaurant: every member's cart is priced against the restaurant THEY chose, never the pool's anchor.
 */
export const CLUSTER_OTHER = 'cl_other';

/** cluster id -> restaurant ids (ids from fixtures/food.json). */
export const RESTAURANT_CLUSTERS: Readonly<Record<string, readonly string[]>> = {
  cl_main_gate: ['rst_gate1_tiffins', 'rst_midnight_dosa', 'rst_night_owl_rolls'],
  cl_hostel_belt: ['rst_biryani_blvd', 'rst_campus_wok', 'rst_healthy_bowl'],
};

const CLUSTER_OF = new Map<string, string>(Object.entries(RESTAURANT_CLUSTERS).flatMap(([c, ids]) => ids.map((id) => [id, c] as const)));

/** Unmapped restaurants share one shared bucket per gate instead of silently becoming a single-restaurant pool. */
export const clusterOf = (restaurantId: string): string => CLUSTER_OF.get(restaurantId) ?? CLUSTER_OTHER;
