'use client';
import { LiveTrackMap } from '@/components/map/LiveTrackMap';
import { podRouteStage, poolRouteStage, SimulatedRouteMap } from '@/components/SimulatedRouteMap';
import type { PodOrderView } from '@/lib/pod-api';
import type { DropDto } from '@/lib/types';
import { useCart } from '@/lib/cart';
import { venueStop } from '@/lib/venueLocation';

export function DropRouteMap({ drop, orders }: { drop: DropDto | null; orders: PodOrderView[] }) {
  // The paid cart order already has its own map at the top of the page.
  const tracking = useCart((s) => s.orders.some((o) => !o.collected));
  if (tracking) return null;

  const foodStage = drop && drop.memberState !== 'CANCELLED' ? poolRouteStage(drop.poolState, drop.memberState === 'DELIVERED') : null;
  if (drop && foodStage) {
    const stop = venueStop(drop.restaurantName);
    return <LiveTrackMap stage={foodStage} stops={stop ? [stop] : []} gate={drop.gate ?? 'Main Gate'} />;
  }
  const pod = orders.find((o) => podRouteStage(o.state) && o.state !== 'DELIVERED');
  if (!pod) return null;
  return <SimulatedRouteMap kind="essentials" stage={podRouteStage(pod.state)!} origins={['Campus partner shop']} gate={drop?.gate ?? null} />;
}