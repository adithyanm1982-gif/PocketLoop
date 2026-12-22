import { getVenues } from './datasets';

export interface MapStop { name: string; address: string; lat: number; lng: number }

export const CAMPUS = { name: 'Saveetha Institutions', lat: 13.027023, lng: 80.016547 };

/** Looks up the exact venue ordered from: by id first, then by name. */
export function venueStop(idOrName: string, fallbackName = idOrName): MapStop | null {
  const v = getVenues().find((x) => x.venueId === idOrName || x.name === fallbackName);
  if (!v?.coordinates) return null;
  return {
    name: v.name,
    address: [v.address, v.area, v.pincode].filter((p, i, all) => p && !all.slice(0, i).some((q) => q.includes(p))).join(', '),
    lat: v.coordinates.lat,
    lng: v.coordinates.lng,
  };
}