/** Typed client for the public /catalog/* routes (dataset v2.0.0). */
import { apiFetch } from './api';

export type VenueKind = 'restaurant' | 'cafe';
export interface Addon { name: string; priceINR: number; pricePaise: number }
export interface MenuItem {
  venueId: string; itemId: string; name: string; category: string; description: string;
  priceINR: number; pricePaise: number; mrpINR: number; mrpPaise: number;
  isVeg: boolean; isJainAvailable: boolean; isBestseller: boolean; isStudentPocketPick: boolean;
  spiceLevel: string; portionSize: string; prepMins: number; caloriesApprox: number;
  tags: string[]; addons: Addon[]; inStock: boolean; coinsEligible: boolean; mealTime: string[]; groupOccasionTags?: string[];
}
export interface DayHours { open: string; close: string; closesNextDay: boolean; isOpen: boolean }
export interface CatalogVenue {
  kind: VenueKind; venueId: string; name: string; category: string; clusterId: string;
  address: string; area: string; pincode: string; coordinates: { lat: number; lng: number };
  googleMapsPlaceId: string | null; phone: string | null; website: string | null;
  cuisines: string[]; dietaryType: string; rating: number; ratingCount: number; ratingCountIsApprox: boolean; ratingSource: string;
  costForTwoINR: number; costForTwoPaise: number; avgPrepTimeMins: number; estDeliveryTimeMins: number;
  straightLineKmFromCampus: number; distanceFromGateKm: number;
  feeTierId: string; soloDeliveryFeeINR: number; soloDeliveryFeePaise: number;
  openingHours: {
    timezone: string; hoursVerified: boolean; summary: string; defaultOpen: string; defaultClose: string;
    weeklySchedule: Record<'MON' | 'TUE' | 'WED' | 'THU' | 'FRI' | 'SAT' | 'SUN', DayHours>; peakSlots: string[];
  };
  highlights: string[]; isPoolEligible: boolean; isDineoutEligible: boolean; coinsEligible: boolean;
  imageSlug: string; activeOfferBanner: string; menu: MenuItem[];
}
export type CatalogVenueSummary = Omit<CatalogVenue, 'menu'> & { menuCount: number };
export interface DineoutSlot { startTime: string; endTime: string; availableSeats: number; note: string }
export interface DineoutOffer {
  offerId: string; title: string; offerType: string; flatOffPercent: number; flatOffINR: number;
  maxDiscountINR: number; maxDiscountPaise: number; minBillINR: number; minBillPaise: number;
  validDays: string[]; validWindow: string; maxCoinsRedeemable: number; coinValueRule: string; minimumPartySize: number;
}
export interface DineoutVenue {
  venueId: string; name: string; address: string; googleMapsPlaceId: string; clusterId: string; diningType: string; ambienceTags: string[];
  coinsEligibleToEarnOnDelivery: boolean; loopCoinsRedeemableOnWeekendDineout: boolean; openingHoursSummary: string;
  seatingCapacity: number; tableConfigs: { tableType: string; count: number; acAvailable: null }[]; parkingAvailable: null;
  studentDiscountBanner: string; avgBillForGroup4INR: number; avgBillForGroup4Paise: number;
  slots: Record<'weekday' | 'saturday' | 'sunday', DineoutSlot[]>;
  dineoutOffers: DineoutOffer[];
  signatureGroupDishes: { itemId: string; name: string; priceINR: number; pricePaise: number; isVeg: boolean }[];
  cancellationPolicy: string; bookingFeeINR: number; bookingFeePaise: number;
}
export interface Coupon {
  code: string; title: string; description: string; discountType: string; discountValue: number;
  minOrderINR: number; minOrderPaise: number; maxDiscountINR: number; maxDiscountPaise: number;
  applicableClusterIds: string[]; applicableVenueIds: string[]; validMealTimes: string[]; validDays: string[];
  isPoolOnly: boolean; termsShort: string;
}
export interface ComboLine {
  venueId: string; itemId: string; name: string; quantity: number; unitPriceINR: number; unitPricePaise: number;
  lineTotalINR: number; lineTotalPaise: number; coinsEligible: boolean;
}
export interface BudgetCombo {
  comboId: string; title: string; priceTier: string; mealTime: string; isPoolOnly: boolean; servesStudents: number;
  applicableVenueIds: string[]; items: ComboLine[]; regularTotalINR: number; regularTotalPaise: number;
  priceINR: number; pricePaise: number; bundleSavingsINR: number; bundleSavingsPaise: number;
  effectiveDiscountPercent: number; pricePerStudentINR: number; coinsEligibleSubtotalINR: number;
  coinsEligibleRule: string; termsShort: string;
}
export interface WeeklyBudgetTemplate {
  name: string; weeklyBudgetINR: number; weeklyBudgetPaise: number;
  allocation: { foodOrdersINR: number; bakeryAndDessertOnlyINR: number }; dineoutWithinFoodOrdersINR: number;
  projectedOrders: { description: string; numberOfOrders: number; subtotalPerOrderINR: number; pooledGateDrop: boolean; eligibleForOrderCoins: boolean; projectedOrderCoins: number }[];
  projectedOrderCoinsBeforeCap: number; projectedStreakBonusCoins: number; projectedLoopCoinsEarned: number; weeklyCapApplied: boolean;
  projectedPooledGateDropOrders: number; assumedDeliverySavingsPerPooledOrderINR: number; projectedWeeklyDeliverySavingsINR: number; projectionNotes: string;
}
export interface DirectoryVenue {
  venueId: string; name: string; clusterId: string; category: string; isPoolEligible: boolean;
  isDineoutEligible: boolean; coinsEligible: boolean; feeTierId: string; soloDeliveryFeeINR: number;
}
export interface RestaurantCluster {
  clusterId: string; clusterName: string; corridorAreas: string[]; venueCount: number;
  venues: { venueId: string; name: string; category: string; area: string; distanceFromGateKm: number; feeTierId: string; soloDeliveryFeeINR: number; soloDeliveryFeePaise: number; coinsEligible: boolean; isDineoutEligible: boolean }[];
}
export interface PoolTemplate {
  templateId: string; label: string; poolKey: string; gateId: string; clusterId: string; venueId: string; venueName: string;
  mealTime: string; windowSeconds: number; exampleJoinedStudents: number; feeTierId: string; soloDeliveryFeeINR: number;
  pooledDeliveryFeePerStudentINR: number; deliverySavingsPerStudentINR: number;
  sampleOrderItem: { itemId: string; name: string; unitPriceINR: number; unitPricePaise: number };
  projectedLoopCoinsEarned: number; isTemplateOnly: boolean;
}
export interface CatalogSummary {
  schemaVersion: string; sourceDir: 'env' | 'default'; loadedFiles: string[]; types: (VenueKind | 'all')[];
  counts: Record<'restaurants' | 'cafesBakeries' | 'dineoutVenues' | 'venueDirectory' | 'coupons' | 'studentBudgetCombos' | 'weeklyBudgetTemplates' | 'restaurantClusters' | 'activePoolTemplates', number>;
}
export interface Page<T> { total: number; count: number; venues: T[] }
export interface CatalogDeals { coupons: Coupon[]; studentBudgetCombos: BudgetCombo[]; weeklyBudgetTemplates: WeeklyBudgetTemplate[]; venueDirectory: DirectoryVenue[] }
export interface CatalogPooling { restaurantClusters: RestaurantCluster[]; activePoolTemplates: PoolTemplate[] }
export interface SearchParams { q?: string; limit?: number }
export interface VenueParams extends SearchParams { type?: VenueKind | 'all'; fields?: 'full' | 'summary' }
export interface DealParams { maxPrice?: number; section?: 'coupons' | 'combos' | 'templates' | 'directory' | 'all' }

function get<T>(path: string, params: object = {}): Promise<T> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) qs.set(k, String(v));
  const s = qs.toString();
  return apiFetch<T>(s ? `${path}?${s}` : path, { skipAuthRedirect: true });
}
export const fetchCatalogSummary = () => get<CatalogSummary>('/catalog/summary');
export function fetchCatalogVenues(p: VenueParams & { fields: 'summary' }): Promise<Page<CatalogVenueSummary>>;
export function fetchCatalogVenues(p?: VenueParams): Promise<Page<CatalogVenue>>;
export function fetchCatalogVenues(p?: VenueParams): Promise<Page<CatalogVenue | CatalogVenueSummary>> {
  return get<Page<CatalogVenue | CatalogVenueSummary>>('/catalog/venues', p);
}
export const fetchCatalogDineout = (p?: SearchParams) => get<Page<DineoutVenue>>('/catalog/dineout', p);
export const fetchCatalogDeals = (p?: DealParams) => get<CatalogDeals>('/catalog/deals', p);
export const fetchCatalogPooling = (p?: { cluster?: string }) => get<CatalogPooling>('/catalog/pooling', p);
