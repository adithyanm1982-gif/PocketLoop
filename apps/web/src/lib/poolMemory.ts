/**
 * Per-tab memory of the last joined pool. GET /pools/active drops cancelled and closed memberships,
 * and snapshots carry no dish or restaurant names, so these survive a reload here.
 */
export interface RememberedPool {
  poolId: string;
  restaurantName?: string;
  itemName?: string;
}

const KEY = 'pocketloop:lastPool';
export const POOL_CHANGED_EVENT = 'pocketloop:pool-changed';

export function rememberPool(p: RememberedPool): void {
  try { window.sessionStorage.setItem(KEY, JSON.stringify(p)); } catch { /* storage unavailable */ }
}

export function recallPool(): RememberedPool | null {
  try {
    const v: unknown = JSON.parse(window.sessionStorage.getItem(KEY) ?? 'null');
    return v && typeof v === 'object' && typeof (v as RememberedPool).poolId === 'string' ? (v as RememberedPool) : null;
  } catch {
    return null;
  }
}

export function forgetPool(): void {
  try { window.sessionStorage.removeItem(KEY); } catch { /* storage unavailable */ }
}
