'use client';
import { lineKey, useCart } from '@/lib/cart';
import type { CatalogVenue, MenuItem } from '@/lib/catalog-api';

export function AddButton({ item, venue }: { item: MenuItem; venue: CatalogVenue }) {
  const lines = useCart((s) => s.lines);
  const add = useCart((s) => s.add);
  const setQty = useCart((s) => s.setQty);
  const key = lineKey(venue.venueId, item.itemId);
  const qty = lines.find((l) => l.key === key)?.qty ?? 0;
  const otherArea = lines.length > 0 && lines[0]?.clusterId !== venue.clusterId;

  if (qty === 0) {
    return (
      <button type="button" disabled={otherArea} onClick={() => add(item, venue)} aria-label={`Add ${item.name}`}
        title={otherArea ? 'Your cart has food from another area' : undefined} className="sw-btn shrink-0">
        {otherArea ? 'Other area' : 'Add'}
      </button>
    );
  }
  return (
    <div role="group" aria-label={`${item.name} quantity`} className="pl-pop flex shrink-0 items-center rounded-full border-2 border-peach-500 bg-white font-extrabold text-accent">
      <button type="button" className="h-11 w-10" aria-label="Remove one" onClick={() => setQty(key, qty - 1)}>−</button>
      <span key={qty} className="pl-pop min-w-6 text-center">{qty}</span>
      <button type="button" className="h-11 w-10" aria-label="Add one more" onClick={() => setQty(key, qty + 1)}>+</button>
    </div>
  );
}