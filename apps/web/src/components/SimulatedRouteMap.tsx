'use client';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { PodOrderState, PoolState } from '@pocketloop/shared';

export type RouteStage = 'waiting' | 'preparing' | 'on_the_way' | 'arrived' | 'delivered';

export function poolRouteStage(state: PoolState, collected: boolean): RouteStage | null {
  if (collected || state === 'CLOSED') return 'delivered';
  if (state === 'OPEN' || state === 'PAYING') return 'waiting';
  if (state === 'LOCKED') return 'preparing';
  if (state === 'OUT_FOR_DELIVERY') return 'on_the_way';
  if (state === 'ARRIVED') return 'arrived';
  return null;
}

export function podRouteStage(state: PodOrderState): RouteStage | null {
  if (state === 'QUOTED') return 'waiting';
  if (state === 'PAID' || state === 'PICKING' || state === 'PACKED') return 'preparing';
  if (state === 'HANDED_TO_RIDER') return 'on_the_way';
  if (state === 'DELIVERED') return 'delivered';
  return null;
}

const STATUS: Record<RouteStage, string> = {
  waiting: 'Waiting to start', preparing: 'Cooking your order', on_the_way: 'Rider is on the way',
  arrived: 'Rider is at your gate', delivered: 'Delivered',
};

const ROUTE = 'M90 430 H230 Q250 430 250 410 V320 Q250 300 270 300 H430 Q450 300 450 280 V200 Q450 180 470 180 H610 Q630 180 630 160 V110 Q630 90 650 90 H710';
const ROADS = ['M-20 430 H820', 'M-20 300 H820', 'M-20 180 H820', 'M-20 90 H820', 'M90 -20 V540', 'M250 -20 V540', 'M450 -20 V540', 'M630 -20 V540', 'M730 -20 V540'];
const COLS = [[105, 130], [265, 170], [465, 150], [645, 70]] as const;
const ROWS = [[105, 60], [195, 90], [315, 100], [445, 60]] as const;
const TONES = ['#FFD8C4', '#FFC9AB', '#FFE5D6'];

const QUERY = '(prefers-reduced-motion: reduce)';
const subscribe = (cb: () => void) => {
  const m = window.matchMedia(QUERY);
  m.addEventListener('change', cb);
  return () => m.removeEventListener('change', cb);
};
const useReducedMotion = () => useSyncExternalStore(subscribe, () => window.matchMedia(QUERY).matches, () => true);

export interface SimulatedRouteMapProps {
  stage: RouteStage;
  origins: string[];
  gate: string | null;
  kind?: 'food' | 'essentials';
  /** 0 to 1 along the route. Without it the rider loops while on the way. */
  progress?: number;
}

export function SimulatedRouteMap({ stage, origins, gate, kind = 'food', progress }: SimulatedRouteMapProps) {
  const reduced = useReducedMotion();
  const path = useRef<SVGPathElement>(null);
  const [loop, setLoop] = useState(0.1);
  const [follow, setFollow] = useState(false);
  const [rider, setRider] = useState({ x: 90, y: 430, length: 0 });

  useEffect(() => {
    if (progress !== undefined || stage !== 'on_the_way' || reduced) return;
    const t = setInterval(() => setLoop((v) => (v > 0.9 ? 0.1 : v + 0.004)), 100);
    return () => clearInterval(t);
  }, [progress, stage, reduced]);

  const t = stage === 'arrived' || stage === 'delivered' ? 1 : stage === 'on_the_way' ? progress ?? loop : 0;

  useEffect(() => {
    const p = path.current;
    if (!p) return;
    const length = p.getTotalLength();
    const point = p.getPointAtLength(length * Math.min(1, Math.max(0, t)));
    setRider({ x: point.x, y: point.y, length });
  }, [t]);

  const view = follow
    ? `${Math.min(400, Math.max(0, rider.x - 200))} ${Math.min(260, Math.max(0, rider.y - 130))} 400 260`
    : '0 0 800 520';
  const origin = origins[0] ?? (kind === 'food' ? 'Restaurant' : 'Partner shop');
  const gateName = gate ?? 'Campus gate';

  return (
    <figure className="pl-card" aria-label={`Simulated delivery map: ${STATUS[stage]}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 p-4">
        <div>
          <p role="status" className="font-display text-xl font-extrabold">{STATUS[stage]}</p>
          <p className="text-xs font-semibold text-cocoa-soft">Simulated route, not live GPS</p>
        </div>
        <button type="button" aria-pressed={follow} onClick={() => setFollow(!follow)} className="pl-chip">{follow ? 'Show full route' : 'Follow rider'}</button>
      </div>

      <svg viewBox={view} className="block aspect-[20/13] w-full bg-[#FFF1E8]" role="img" aria-label={`Route from ${origin} to ${gateName}`}>
        {COLS.map(([x, w], i) => ROWS.map(([y, h], j) => (
          <g key={`${i}-${j}`}>
            <rect x={x} y={y} width={w} height={h} rx="10" fill={TONES[(i + j) % 3]} />
            {[0, 1, 2].filter((n) => n * 42 + 40 < w).map((n) => (
              <g key={n}>
                <rect x={x + 10 + n * 42} y={y + 14} width="32" height={h - 24} rx="6" fill="#FFB592" opacity=".55" />
                <rect x={x + 10 + n * 42} y={y + 8} width="32" height={h - 24} rx="6" fill="#fff" />
                <path d={`M${x + 17 + n * 42} ${y + 18}h6m6 0h6M${x + 17 + n * 42} ${y + 30}h6m6 0h6`} stroke="#FF9A6B" strokeWidth="4" />
              </g>
            ))}
          </g>
        )))}

        <g fill="none" strokeLinecap="round">
          {ROADS.map((d) => <path key={d} d={d} stroke="#FFC9AB" strokeWidth="24" />)}
          {ROADS.map((d) => <path key={d} d={d} stroke="#fff" strokeWidth="19" />)}
          {ROADS.map((d) => <path key={d} d={d} stroke="#FFD8C4" strokeWidth="2" strokeDasharray="9 11" />)}
        </g>

        {!reduced && ROADS.slice(0, 4).map((d, i) => (
          <rect key={d} x="-9" y="-5" width="18" height="10" rx="4" fill="#FF9A6B">
            <animateMotion path={d} dur={`${11 + i * 3}s`} begin={`-${i * 4}s`} repeatCount="indefinite" rotate="auto" />
          </rect>
        ))}

        <path ref={path} d={ROUTE} fill="none" stroke="#FFB592" strokeWidth="11" strokeLinecap="round" />
        <path d={ROUTE} fill="none" stroke="#FF5200" strokeWidth="11" strokeLinecap="round" strokeDasharray={`${rider.length * t} ${rider.length || 9999}`} opacity={t > 0 ? 1 : 0} />
        <path d={ROUTE} fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeDasharray="2 14">
          {!reduced && <animate attributeName="stroke-dashoffset" from="32" to="0" dur="1s" repeatCount="indefinite" />}
        </path>

        <g transform="translate(90 430)">
          <circle r="24" fill="#fff" stroke="#FF5200" strokeWidth="4" />
          <text textAnchor="middle" dy="8" fontSize="22">🍳</text>
          {stage === 'preparing' && !reduced && [-10, 2, 14].map((dx, i) => (
            <circle key={dx} cx={dx} cy="-28" r="5" fill="#FF9A6B">
              <animate attributeName="cy" values="-28;-62" dur="1.6s" begin={`${i * 0.4}s`} repeatCount="indefinite" />
              <animate attributeName="opacity" values="1;0" dur="1.6s" begin={`${i * 0.4}s`} repeatCount="indefinite" />
            </circle>
          ))}
          <text y="48" textAnchor="middle" fontSize="15" fontWeight="800" fill="#5A2410" stroke="#fff" strokeWidth="5" paintOrder="stroke">{origin.slice(0, 20)}</text>
        </g>

        <g transform="translate(710 90)">
          {!reduced && [0, 1].map((i) => (
            <circle key={i} r="20" fill="none" stroke="#FF5200" strokeWidth="3">
              <animate attributeName="r" values="20;58" dur="2s" begin={`${i}s`} repeatCount="indefinite" />
              <animate attributeName="opacity" values=".8;0" dur="2s" begin={`${i}s`} repeatCount="indefinite" />
            </circle>
          ))}
          <circle r="24" fill="#FF5200" stroke="#fff" strokeWidth="4" />
          <text textAnchor="middle" dy="8" fontSize="22">🏫</text>
          <text y="48" textAnchor="middle" fontSize="15" fontWeight="800" fill="#5A2410" stroke="#fff" strokeWidth="5" paintOrder="stroke">{gateName}</text>
        </g>

        <g style={{ transform: `translate(${rider.x}px, ${rider.y}px)`, transition: reduced ? undefined : 'transform .25s linear' }}>
          <circle r="30" fill="#FF5200" opacity=".22" />
          <circle r="21" fill="#fff" stroke="#FF5200" strokeWidth="4" />
          <text textAnchor="middle" dy="8" fontSize="23" transform="scale(-1 1)">🛵</text>
        </g>
      </svg>
    </figure>
  );
}