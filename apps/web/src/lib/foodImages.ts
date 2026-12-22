/** Stock photos matched by keyword, for catalog entries that have no image of their own. */
const u = (id: string) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=800&q=70`;

const RULES: [RegExp, string][] = [
  [/biry|biri/i, u('photo-1563379091339-03b21ab4a4f8')],
  [/dosa/i, u('photo-1668236543090-82eba5ee5976')],
  [/idli|tiffin|south indian/i, u('photo-1589301760014-d929f3979dbc')],
  [/pizza/i, u('photo-1513104890138-7c749659a591')],
  [/chinese|noodle/i, u('photo-1585032226651-759b368d7246')],
  [/coffee|tea\b/i, u('photo-1509042239860-f550ce710b93')],
  [/cafe|café|bakery|bake|cake/i, u('photo-1554118811-1e0d58224f24')],
  [/dessert|sweet|ice/i, u('photo-1666190090892-bd1d4b3e1d1a')],
  [/juice|shake|smoothie/i, u('photo-1553530666-ba11a7da3888')],
  [/grill|bbq|arab|mandi|kebab/i, u('photo-1544025162-d76694265947')],
  [/roll|wrap|shawarma/i, u('photo-1626700051175-6818013e1d4f')],
  [/meal|thali|north indian|mughlai/i, u('photo-1585937421612-70a008356fbe')],
];

const FALLBACK = u('photo-1546069901-ba9599a7e63c');

export const foodImageFor = (text: string): string => RULES.find(([re]) => re.test(text))?.[1] ?? FALLBACK;