/** Canonical key stored in `pools.key` (unique while OPEN). Joinability is decided by `deadline`, not by the key. */
export const poolKey = (gate: string, restaurantId: string): string => `${gate.trim().toLowerCase()}|${restaurantId}`;
