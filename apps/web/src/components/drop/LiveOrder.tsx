'use client';
import { useEffect, useState } from 'react';
import { LiveTrackMap } from '@/components/map/LiveTrackMap';
import type { RouteStage } from '@/components/SimulatedRouteMap';
import { useCart, type Order } from '@/lib/cart';
import { venueStop, type MapStop } from '@/lib/venueLocation';

const STEPS = ['Confirmed', 'Cooking', 'On the way', 'At your gate'];
const COOK_AT = 8, RIDE_AT = 30, ARRIVE_AT = 80;

export function LiveOrder({ order }: { order: Order }) {
  const { skipAhead, collect } = useCart();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);

  const secs = Math.max(0, (now - order.placedAt + order.boostMs) / 1000);
  const step = secs >= ARRIVE_AT ? 3 : secs >= RIDE_AT ? 2 : secs >= COOK_AT ? 1 : 0;
  const stage: RouteStage = step === 3 ? 'arrived' : step === 2 ? 'on_the_way' : 'preparing';
  const left = Math.ceil(Math.max(0, ARRIVE_AT - secs));
  const venues = new Map(order.lines.map((l) => [l.key.split(':')[0]!, l.venueName]));
  const stops = [...venues].map(([id, name]) => venueStop(id, name)).filter((s): s is MapStop => !!s);

  return (
    <section className="space-y-4 pt-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-2xl font-extrabold">{step === 3 ? 'Your food is here' : 'Tracking your order'}</h2>
          <p className="text-sm font-semibold text-cocoa-soft">Order {order.id}, paid ₹{order.total} (demo)</p>
        </div>
        <p className="font-display text-4xl font-extrabold text-accent">{step === 3 ? 'Arrived' : `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`}</p>
      </div>

      <LiveTrackMap stage={stage} stops={stops} gate={order.gate} progress={(secs - RIDE_AT) / (ARRIVE_AT - RIDE_AT)} />

      <ol className="pl-card grid grid-cols-4 gap-2 p-4 text-center">
        {STEPS.map((label, i) => (
          <li key={label} aria-current={i === step ? 'step' : undefined}>
            <div className={`h-2 rounded-full ${i <= step ? 'bg-peach-500' : 'bg-peach-100'}`} />
            <p className={`mt-2 text-xs font-extrabold ${i <= step ? 'text-accent' : 'text-cocoa-soft'}`}>{label}</p>
          </li>
        ))}
      </ol>

      {step < 3 ? (
        <button type="button" onClick={() => skipAhead(order.id, 20_000)} className="sw-btn-ghost w-full">Speed up the demo by 20 seconds</button>
      ) : (
        <div className="pl-card p-5 text-center">
          <p className="text-sm font-bold">Show this pickup code to the rider</p>
          <p className="my-2 font-display text-5xl font-extrabold tracking-[.2em] text-accent">{order.code}</p>
          <button type="button" onClick={() => collect(order.id)} className="sw-btn w-full">I’ve collected it</button>
        </div>
      )}

      <div className="pl-card p-4">
        <h3 className="text-lg font-extrabold">In this order</h3>
        {order.lines.map((l) => (
          <p key={l.key} className="flex justify-between text-sm font-semibold"><span>{l.qty} × {l.name} · {l.venueName}</span><span>₹{l.price * l.qty}</span></p>
        ))}
      </div>
    </section>
  );
}