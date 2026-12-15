/** Readable restaurant names from the food fixture; unknown ids (or no fixture) fall back to the id. */
import { readFileSync } from 'node:fs';

let names: Map<string, string> | undefined;

function load(): Map<string, string> {
  try {
    const dir = process.env.FIXTURES_DIR;
    const url = dir ? new URL(`file://${dir.replace(/\/$/, '')}/food.json`) : new URL('../../../../fixtures/food.json', import.meta.url);
    const data = JSON.parse(readFileSync(url, 'utf8')) as { search_restaurants?: { restaurants?: Array<{ restaurantId: string; name: string }> } };
    return new Map((data.search_restaurants?.restaurants ?? []).map((r) => [r.restaurantId, r.name]));
  } catch {
    return new Map();
  }
}

export const restaurantName = (id: string): string => (names ??= load()).get(id) ?? id;
