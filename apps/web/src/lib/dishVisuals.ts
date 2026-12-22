/** Deterministic visual metadata for every fixture dish & restaurant (Swiggy Phase 1). */
export interface Visual {
  imageUrl: string;
  fallbackGradient: string;
  emoji: string;
  rating: string;
  ratingCount: string;
  prepTime: string;
  isBestseller: boolean;
}

const u = (id: string) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=400&q=70`;

const IMG = {
  idli: u('photo-1589301760014-d929f3979dbc'),
  dosa: u('photo-1668236543090-82eba5ee5976'),
  coffee: u('photo-1509042239860-f550ce710b93'),
  thali: u('photo-1585937421612-70a008356fbe'),
  biryani: u('photo-1563379091339-03b21ab4a4f8'),
  roll: u('photo-1626700051175-6818013e1d4f'),
  wrap: u('photo-1626078299034-94a3d0a6f1c2'),
  noodles: u('photo-1585032226651-759b368d7246'),
  rice: u('photo-1603133872878-684f208fb84b'),
  manchurian: u('photo-1645696301019-35adcc18d5ba'),
  salad: u('photo-1512621776951-a57141f2eefd'),
  bowl: u('photo-1546069901-ba9599a7e63c'),
  smoothie: u('photo-1553530666-ba11a7da3888'),
  fruit: u('photo-1490474418585-ba9bad8fd0ea'),
  dessert: u('photo-1666190090892-bd1d4b3e1d1a'),
  platter: u('photo-1555939594-58d7cb561ad1'),
  cafe: u('photo-1554118811-1e0d58224f24'),
  pizza: u('photo-1513104890138-7c749659a591'),
  grill: u('photo-1544025162-d76694265947'),
  fine: u('photo-1414235077428-338989a2e8c0'),
  mughlai: u('photo-1585937421612-70a008356fbe'),
} as const;

const G = {
  orange: 'linear-gradient(135deg,#FFB067 0%,#FF5200 100%)',
  green: 'linear-gradient(135deg,#7BD8A8 0%,#0F7A55 100%)',
  red: 'linear-gradient(135deg,#FF9A8B 0%,#B42318 100%)',
  amber: 'linear-gradient(135deg,#FFD98A 0%,#F5A524 100%)',
  brown: 'linear-gradient(135deg,#C9A27A 0%,#7A4E2D 100%)',
  plum: 'linear-gradient(135deg,#6B4A8A 0%,#1E112A 100%)',
  pink: 'linear-gradient(135deg,#FFC2D4 0%,#F26B8A 100%)',
} as const;

// [image, gradient, emoji, rating, count, prep, bestseller]
type Row = [string, string, string, string, string, string, boolean?];

const DISHES: Record<string, Row> = {
  itm_g1_001: [IMG.idli, G.amber, '🍚', '4.4', '1.2K+', '10-15 mins', true],
  itm_g1_002: [IMG.dosa, G.orange, '🥞', '4.3', '980+', '15-20 mins'],
  itm_g1_003: [IMG.dosa, G.orange, '🥞', '4.5', '2.1K+', '15-20 mins', true],
  itm_g1_004: [IMG.idli, G.amber, '🍛', '4.2', '640+', '15-20 mins'],
  itm_g1_005: [IMG.coffee, G.brown, '☕', '4.6', '3.4K+', '5-10 mins', true],
  itm_g1_006: [IMG.thali, G.green, '🍱', '4.3', '870+', '20-25 mins'],
  itm_g1_007: [IMG.thali, G.green, '🍱', '4.1', '210+', '30-35 mins'],
  itm_g1_008: [IMG.idli, G.amber, '🍩', '4.2', '510+', '10-15 mins'],
  itm_bb_001: [IMG.biryani, G.red, '🍗', '4.4', '3.8K+', '25-30 mins', true],
  itm_bb_002: [IMG.biryani, G.green, '🥘', '4.1', '1.1K+', '25-30 mins'],
  itm_bb_003: [IMG.biryani, G.amber, '🥚', '4.0', '720+', '25-30 mins'],
  itm_bb_004: [IMG.mughlai, G.pink, '🥣', '4.2', '460+', '10-15 mins'],
  itm_bb_005: [IMG.mughlai, G.green, '🌶️', '4.1', '390+', '20-25 mins'],
  itm_bb_006: [IMG.platter, G.red, '🍲', '4.3', '340+', '40-45 mins', true],
  itm_bb_007: [IMG.dessert, G.brown, '🍮', '4.5', '1.6K+', '10-15 mins'],
  itm_no_001: [IMG.roll, G.amber, '🌯', '4.1', '1.9K+', '15-20 mins', true],
  itm_no_002: [IMG.roll, G.green, '🌯', '4.0', '1.3K+', '15-20 mins'],
  itm_no_003: [IMG.roll, G.red, '🌯', '4.2', '2.2K+', '15-20 mins', true],
  itm_no_004: [IMG.wrap, G.green, '🫔', '3.9', '540+', '15-20 mins'],
  itm_no_005: [IMG.coffee, G.brown, '🥤', '4.3', '1.5K+', '5-10 mins'],
  itm_no_006: [IMG.platter, G.orange, '📦', '4.0', '260+', '30-35 mins'],
  itm_cw_001: [IMG.noodles, G.amber, '🍜', '4.0', '2.4K+', '20-25 mins', true],
  itm_cw_002: [IMG.rice, G.orange, '🍛', '3.9', '1.4K+', '20-25 mins'],
  itm_cw_003: [IMG.manchurian, G.brown, '🥡', '4.0', '1.1K+', '20-25 mins'],
  itm_cw_004: [IMG.roll, G.amber, '🥟', '3.8', '690+', '15-20 mins'],
  itm_cw_005: [IMG.noodles, G.red, '🍜', '4.1', '880+', '25-30 mins'],
  itm_cw_006: [IMG.platter, G.red, '🥘', '4.2', '180+', '40-45 mins'],
  itm_hb_001: [IMG.salad, G.green, '🥗', '4.4', '820+', '10-15 mins'],
  itm_hb_002: [IMG.bowl, G.green, '🥙', '4.5', '1.0K+', '15-20 mins', true],
  itm_hb_003: [IMG.smoothie, G.amber, '🥤', '4.3', '730+', '10-15 mins'],
  itm_hb_004: [IMG.fruit, G.pink, '🍓', '4.4', '560+', '10-15 mins'],
  itm_hb_005: [IMG.bowl, G.orange, '🍱', '4.2', '470+', '15-20 mins'],
  itm_hb_006: [IMG.bowl, G.amber, '🍗', '4.4', '650+', '20-25 mins'],
  itm_md_001: [IMG.dosa, G.orange, '🥞', '4.4', '1.7K+', '15-20 mins', true],
  itm_md_002: [IMG.dosa, G.amber, '🥞', '4.2', '900+', '15-20 mins'],
  itm_md_003: [IMG.coffee, G.brown, '☕', '4.3', '1.2K+', '5-10 mins'],
};

const RESTAURANTS: Record<string, Row> = {
  rst_gate1_tiffins: [IMG.dosa, G.orange, '🥞', '4.3', '5.2K+', '18 mins', true],
  rst_biryani_blvd: [IMG.biryani, G.red, '🍗', '4.1', '8.4K+', '28 mins', true],
  rst_night_owl_rolls: [IMG.roll, G.amber, '🌯', '4.0', '3.9K+', '22 mins'],
  rst_campus_wok: [IMG.noodles, G.orange, '🍜', '3.9', '4.6K+', '25 mins'],
  rst_healthy_bowl: [IMG.bowl, G.green, '🥗', '4.4', '2.1K+', '20 mins'],
  rst_midnight_dosa: [IMG.dosa, G.plum, '🌙', '4.2', '2.8K+', 'Opens 6 PM'],
  dn_terrace_kitchen: [IMG.fine, G.plum, '🍽️', '4.4', '1.8K+', 'Book a table', true],
  dn_spice_route: [IMG.mughlai, G.red, '🍛', '4.2', '2.3K+', 'Book a table'],
  dn_cafe_quietude: [IMG.cafe, G.brown, '☕', '4.5', '1.4K+', 'Book a table', true],
  dn_brew_bites: [IMG.pizza, G.orange, '🍕', '4.0', '3.1K+', 'Book a table'],
  dn_lakeview_grill: [IMG.grill, G.red, '🥩', '4.0', '1.0K+', 'Book a table'],
};

const toVisual = (r: Row): Visual => ({
  imageUrl: r[0], fallbackGradient: r[1], emoji: r[2], rating: r[3], ratingCount: r[4], prepTime: r[5], isBestseller: !!r[6],
});

const DEFAULT: Visual = {
  imageUrl: '', fallbackGradient: G.orange, emoji: '🍽️', rating: '4.0', ratingCount: '500+', prepTime: '20-25 mins', isBestseller: false,
};

/** Look up by menu_item_id or restaurantId; unknown ids get a deterministic default (never throws). */
export function getVisual(id: string | null | undefined): Visual {
  if (!id) return DEFAULT;
  const row = DISHES[id] ?? RESTAURANTS[id];
  return row ? toVisual(row) : DEFAULT;
}

export const dishVisualIds = Object.keys(DISHES);
export const restaurantVisualIds = Object.keys(RESTAURANTS);
