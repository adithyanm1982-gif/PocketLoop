import restaurants from '../../../../data/datasets/pocketloop_restaurants_v2.json';
import cafes from '../../../../data/datasets/pocketloop_cafes_bakeries_v2.json';
import rewards from '../../../../data/datasets/pocketloop_discounts_rewards_v2.json';
import pooling from '../../../../data/datasets/pocketloop_pooling_config_v2.json';
import type { BudgetCombo, CatalogVenue, Coupon } from './catalog-api';

export const getVenues = (): CatalogVenue[] =>
  [...restaurants.venues, ...cafes.venues] as unknown as CatalogVenue[];

export const getCombos = (): BudgetCombo[] =>
  rewards.studentBudgetCombos as unknown as BudgetCombo[];

export const getCoupons = (): Coupon[] => rewards.coupons as unknown as Coupon[];

export const getFees = () => pooling.fees;
export type Fees = ReturnType<typeof getFees>;