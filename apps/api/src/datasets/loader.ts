/** Cached, read-only loader for the v2.0.0 datasets. Missing or invalid files yield empty results, never a crash. */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCHEMA_VERSION = '2.0.0';
export const DATASET_FILES = {
  restaurants: 'pocketloop_restaurants_v2.json',
  cafes: 'pocketloop_cafes_bakeries_v2.json',
  dineout: 'pocketloop_dineout_dataset_v2.json',
  discounts: 'pocketloop_discounts_rewards_v2.json',
  pooling: 'pocketloop_pooling_config_v2.json',
} as const;

export type Row = Record<string, unknown>;
export interface FoodVenue extends Row { venueId: string; name: string; area: string; cuisines: string[]; highlights: string[] }
export type VenueKind = 'restaurant' | 'cafe';

const cache = new Map<string, Row | null>();

const sourceDir = (): string =>
  process.env.DATASETS_DIR ? resolve(process.env.DATASETS_DIR) : fileURLToPath(new URL('../../../../data/datasets', import.meta.url));

function load(key: keyof typeof DATASET_FILES): Row | null {
  const path = join(sourceDir(), DATASET_FILES[key]);
  const hit = cache.get(path);
  if (hit !== undefined) return hit;
  let data: Row | null = null;
  try {
    const json = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) as Row | null;
    if (json?.schemaVersion !== SCHEMA_VERSION) throw new Error(`expected schemaVersion ${SCHEMA_VERSION}`);
    data = json;
  } catch (e) {
    console.warn(`[datasets] ${DATASET_FILES[key]} unavailable: ${(e as Error).message}`);
  }
  cache.set(path, data); // failures are cached too: one warning per file, restart to reload
  return data;
}

const list = <T = Row>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

export const getRestaurants = (): FoodVenue[] => list<FoodVenue>(load('restaurants')?.venues);
export const getCafesBakeries = (): FoodVenue[] => list<FoodVenue>(load('cafes')?.venues);
export const getAllFoodVenues = (): (FoodVenue & { kind: VenueKind })[] => [
  ...getRestaurants().map((v) => ({ ...v, kind: 'restaurant' as const })),
  ...getCafesBakeries().map((v) => ({ ...v, kind: 'cafe' as const })),
];
export const getDineoutVenues = (): Row[] => list(load('dineout')?.dineoutVenues);
export function getDiscountsData() {
  const d = load('discounts');
  return {
    venueDirectory: list(d?.venueDirectory),
    coupons: list(d?.coupons),
    studentBudgetCombos: list(d?.studentBudgetCombos),
    weeklyBudgetTemplates: list(d?.weeklyBudgetTemplates),
  };
}
export function getPoolingConfig() {
  const p = load('pooling');
  return { restaurantClusters: list(p?.restaurantClusters), activePoolTemplates: list(p?.activePoolTemplates) };
}
export function getDatasetSummary() {
  const loadedFiles = (Object.keys(DATASET_FILES) as (keyof typeof DATASET_FILES)[]).filter((k) => load(k)).map((k) => DATASET_FILES[k]);
  const d = getDiscountsData();
  const p = getPoolingConfig();
  return {
    schemaVersion: SCHEMA_VERSION,
    sourceDir: process.env.DATASETS_DIR ? ('env' as const) : ('default' as const),
    loadedFiles,
    counts: {
      restaurants: getRestaurants().length,
      cafesBakeries: getCafesBakeries().length,
      dineoutVenues: getDineoutVenues().length,
      venueDirectory: d.venueDirectory.length,
      coupons: d.coupons.length,
      studentBudgetCombos: d.studentBudgetCombos.length,
      weeklyBudgetTemplates: d.weeklyBudgetTemplates.length,
      restaurantClusters: p.restaurantClusters.length,
      activePoolTemplates: p.activePoolTemplates.length,
    },
  };
}
