/** Deterministic guardrails that run before any LLM call. Read-only. */

export const SENSITIVE_DEFAULT_REPLY =
  "That one's outside what I can help with here. I'm good for food, Essentials, pools, coins, budget and Dineout. " +
  'If you or someone else is in danger, call 112, or Tele-MANAS on 14416.';

// Phrase-level on purpose, so food slang ("dying for pizza", "killer biryani") is not caught.
const SENSITIVE: readonly RegExp[] = [
  /\b(suicid\w*|self[\s-]?harm\w*|kill(ing)? (myself|someone|him|her|them)|end(ing)? my life|want(ed)? to die|hurt(ing)? myself)\b/,
  /\b(porn\w*|nudes?|sexual\w*|have sex)\b/,
  /\b((make|build|buy) (a )?(bomb|gun|weapon|explosive)s?|cocaine|heroin|meth|buy (weed|drugs))\b/,
  /\b(election|politic(s|al|ian)|vote for|which (party|religion|caste)|religio(n|us)|casteis[mt]|terroris[mt])\b/,
];

export const isSensitivePrompt = (text: string): boolean => {
  const t = text.normalize('NFKC').toLowerCase();
  return SENSITIVE.some((re) => re.test(t));
};

// Only unambiguous shop items: food words such as noodles or chips stay with food search.
const ESSENTIALS = /\b(essentials?|stationery|toiletries|groceries|supplies|tooth\s?paste|shampoo|note\s?books?|pens?|highlighters?|(desk )?lamps?)\b/i;
const OTHER_FLOW = /\b(pool|budget|spent|spend|coins?|wallet|dine ?out|table)\b/i;

export const isEssentialsPrompt = (text: string): boolean => ESSENTIALS.test(text) && !OTHER_FLOW.test(text);
