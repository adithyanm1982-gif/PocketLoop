import { clusterOf } from './cluster';

/**
 * Canonical key stored in `pools.key` (unique while OPEN): "<gate lower>|<clusterId>".
 * Phase 19: keyed by restaurant cluster, not by a single restaurant. Joinability is decided by `deadline`, not by the key.
 * Callers keep using the gate prefix (key.split('|')[0]) for gate checks.
 */
export const poolKey = (gate: string, restaurantId: string): string => `${gate.trim().toLowerCase()}|${clusterOf(restaurantId)}`;
