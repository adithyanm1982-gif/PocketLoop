'use client';
import 'leaflet/dist/leaflet.css';
import type * as Leaflet from 'leaflet';
import { useEffect, useRef, useState } from 'react';
import type { RouteStage } from '@/components/SimulatedRouteMap';
import { CAMPUS, type MapStop } from '@/lib/venueLocation';

type LL = [number, number];
interface Route { points: LL[]; km: number; roads: { name: string; endKm: number }[]; real: boolean }

const STATUS: Record<RouteStage, string> = {
  waiting: 'Waiting to start', preparing: 'Restaurant is preparing your food', on_the_way: 'Rider is on the way',
  arrived: 'Rider is at your gate', delivered: 'Delivered',
};

function distKm(a: LL, b: LL) {
  const r = Math.PI / 180;
  const x = (b[1] - a[1]) * r * Math.cos(((a[0] + b[0]) / 2) * r);
  const y = (b[0] - a[0]) * r;
  return Math.hypot(x, y) * 6371;
}

function pointAt(points: LL[], t: number): { pos: LL; done: LL[] } {
  const total = points.slice(1).reduce((s, p, i) => s + distKm(points[i]!, p), 0);
  let left = total * Math.min(1, Math.max(0, t));
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!, d = distKm(a, b);
    if (left <= d) {
      const f = d ? left / d : 0;
      const pos: LL = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
      return { pos, done: [...points.slice(0, i), pos] };
    }
    left -= d;
  }
  return { pos: points[points.length - 1]!, done: points };
}

/** Real road route from the public OSRM server, with a straight line if it is unreachable. */
async function fetchRoute(pts: LL[], signal: AbortSignal): Promise<Route> {
  try {
    const path = pts.map(([a, b]) => `${b},${a}`).join(';');
    const res = await fetch(`https://router.project-osrm.org/route/v1/driving/${path}?overview=full&geometries=geojson&steps=true`, { signal });
    const r = (await res.json()).routes[0];
    let run = 0;
    const roads = r.legs.flatMap((l: { steps: { name: string; distance: number }[] }) => l.steps)
      .map((s: { name: string; distance: number }) => ({ name: s.name, endKm: (run += s.distance / 1000) }));
    return { points: r.geometry.coordinates.map(([lng, lat]: number[]) => [lat, lng] as LL), km: r.distance / 1000, roads, real: true };
  } catch {
    return { points: pts, km: pts.slice(1).reduce((s, p, i) => s + distKm(pts[i]!, p), 0), roads: [], real: false };
  }
}

const pin = (L: typeof Leaflet, emoji: string, bg: string, size = 40) =>
  L.divIcon({
    className: '',
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    html: `<div style="width:${size}px;height:${size}px;display:grid;place-items:center;border-radius:50%;background:${bg};border:3px solid #fff;box-shadow:0 4px 14px rgba(90,36,16,.45);font-size:${size / 2}px">${emoji}</div>`,
  });

export function LiveTrackMap({ stage, stops, gate, progress }: { stage: RouteStage; stops: MapStop[]; gate: string; progress?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const api = useRef<{ L: typeof Leaflet; map: Leaflet.Map } | null>(null);
  const layers = useRef<{ group: Leaflet.LayerGroup; done: Leaflet.Polyline; rider: Leaflet.Marker } | null>(null);
  const [ready, setReady] = useState(false);
  const [route, setRoute] = useState<Route | null>(null);
  const [follow, setFollow] = useState(false);
  const [loop, setLoop] = useState(0.05);
  const key = stops.map((s) => `${s.lat},${s.lng}`).join('|');

  useEffect(() => {
    let cancelled = false;
    void import('leaflet').then((mod) => {
      if (cancelled || !box.current) return;
      const L = ((mod as unknown as { default?: typeof Leaflet }).default ?? mod) as typeof Leaflet;
      const map = L.map(box.current, { zoomControl: false }).setView([CAMPUS.lat, CAMPUS.lng], 14);
      const streets = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(map);
      const satellite = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Imagery © Esri' });
      L.control.layers({ Streets: streets, Satellite: satellite }).addTo(map);
      L.control.zoom({ position: 'bottomright' }).addTo(map);
      L.control.scale({ imperial: false }).addTo(map);
      L.circle([CAMPUS.lat, CAMPUS.lng], { radius: 450, color: '#FF5200', weight: 2, dashArray: '6 8', fillOpacity: 0.08 })
        .bindTooltip(CAMPUS.name).addTo(map);
      api.current = { L, map };
      setReady(true);
    });
    return () => { cancelled = true; api.current?.map.remove(); api.current = null; };
  }, []);

  useEffect(() => {
    setRoute(null);
    if (!stops.length) return;
    const ctl = new AbortController();
    const pts: LL[] = [...stops.map((s) => [s.lat, s.lng] as LL), [CAMPUS.lat, CAMPUS.lng]];
    void fetchRoute(pts, ctl.signal).then((r) => { if (!ctl.signal.aborted) setRoute(r); });
    return () => ctl.abort();
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!ready || !route || !api.current) return;
    const { L, map } = api.current;
    const group = L.layerGroup().addTo(map);
    L.polyline(route.points, { color: '#fff', weight: 11 }).addTo(group);
    L.polyline(route.points, { color: '#FFB592', weight: 6, dashArray: route.real ? undefined : '8 10' }).addTo(group);
    const done = L.polyline([], { color: '#FF5200', weight: 6 }).addTo(group);
    stops.forEach((s) => {
      const popup = document.createElement('div');
      popup.textContent = `${s.name}: ${s.address}`;
      L.marker([s.lat, s.lng], { icon: pin(L, '🍽️', '#fff') }).bindPopup(popup).bindTooltip(s.name, { permanent: true, direction: 'top', offset: [0, -20] }).addTo(group);
    });
    L.marker([CAMPUS.lat, CAMPUS.lng], { icon: pin(L, '🏫', '#FF5200') }).bindTooltip(gate, { permanent: true, direction: 'bottom', offset: [0, 20] }).addTo(group);
    const rider = L.marker(route.points[0]!, { icon: pin(L, '🛵', '#FFEBE0', 48), zIndexOffset: 1000 }).addTo(group);
    map.fitBounds(L.latLngBounds(route.points), { padding: [50, 50] });
    layers.current = { group, done, rider };
    return () => { group.remove(); layers.current = null; };
  }, [ready, route, gate]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (progress !== undefined || stage !== 'on_the_way') return;
    const t = setInterval(() => setLoop((v) => Math.min(0.95, v + 0.002)), 250);
    return () => clearInterval(t);
  }, [stage, progress]);

  const t = stage === 'arrived' || stage === 'delivered' ? 1 : stage === 'on_the_way' ? Math.min(1, Math.max(0, progress ?? loop)) : 0;

  useEffect(() => {
    if (!route || !layers.current) return;
    const { pos, done } = pointAt(route.points, t);
    layers.current.rider.setLatLng(pos);
    layers.current.done.setLatLngs(done);
    if (follow) api.current?.map.setView(pos, 16, { animate: true });
  }, [t, follow, route, ready]);

  const road = route?.roads.find((r) => r.endKm >= route.km * t)?.name;
  const chip = 'min-h-[44px] rounded-full border border-peach-300 bg-white px-4 text-xs font-extrabold';

  return (
    <figure className="overflow-hidden rounded-[24px] border border-peach-200 bg-white shadow-sw-float" aria-label={`Delivery map: ${STATUS[stage]}`}>
      <div className="p-4">
        <p role="status" className="font-display text-xl font-extrabold">{STATUS[stage]}</p>
        <p className="text-xs font-semibold text-cocoa-soft">
          {stage === 'on_the_way' && road ? `Now on ${road}` : 'Poonamallee–Thandalam corridor'} · Simulated rider, not live GPS
        </p>
      </div>
      <div ref={box} className="isolate h-[60vh] min-h-[360px] w-full" />
      {route && (
        <dl className="grid grid-cols-3 divide-x divide-peach-200 border-b border-peach-200 py-3 text-center">
          {[['Total route', route.km], ['Covered', route.km * t], ['Remaining', route.km * (1 - t)]].map(([label, km]) => (
            <div key={label}>
              <dt className="text-[11px] font-bold text-cocoa-soft">{label}</dt>
              <dd className="font-display text-lg font-extrabold">{Number(km).toFixed(1)} km</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="flex flex-wrap gap-2 p-3">
        <button type="button" className={chip} aria-pressed={follow} onClick={() => setFollow(!follow)}>{follow ? 'Stop following' : '🛵 Follow rider'}</button>
        <button type="button" className={chip} onClick={() => { setFollow(false); if (route) api.current?.map.fitBounds(route.points, { padding: [50, 50] }); }}>Whole route</button>
        <button type="button" className={chip} onClick={() => { setFollow(false); api.current?.map.setView([CAMPUS.lat, CAMPUS.lng], 16); }}>🏫 Campus</button>
      </div>
      <figcaption className="space-y-2 border-t border-peach-200 p-4 text-sm">
        {stops.map((s) => (
          <p key={s.name}><strong>Pickup: {s.name}</strong><br /><span className="text-cocoa-soft">{s.address}</span></p>
        ))}
        <p><strong>Drop: {gate}</strong><br /><span className="text-cocoa-soft">{CAMPUS.name}, Thandalam, Chennai 602105</span></p>
        {!stops.length && <p role="alert">Restaurant location not found, so no route is shown.</p>}
        {route && !route.real && <p>Road routing is unavailable, so the dashed line is a straight estimate.</p>}
      </figcaption>
    </figure>
  );
}