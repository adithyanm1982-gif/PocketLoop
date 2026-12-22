'use client';
import Link from 'next/link';
import { useScreenContext } from '@/components/AssistantPageContext';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { MIN_BILL_PAISE, TABLE_CAP } from '@pocketloop/shared';
import { AttributionBadge } from '@/components/AttributionBadge';
import { ConsentBanner } from '@/components/ConsentBanner';
import { DishThumbnail } from '@/components/DishThumbnail';
import { Photo } from '@/components/food/Photo';
import { Icon } from '@/components/Icon';
import { useMe } from '@/components/MeProvider';
import { apiFetch, errorMessage, formatInr, rupeesToPaise } from '@/lib/api';
import { fetchCatalogDineout, type DineoutVenue } from '@/lib/catalog-api';
import { SwiggyButton } from '@/components/swiggy-ui/SwiggyButton';
import type { BookingDto, BookResponse, CrewResponse, CrewsResponse, CrewSummary, DineoutRestaurant, DineoutSearchResponse, DineoutSlot, DineoutSlotsResponse, WalletDto } from '@/lib/types';

const GEO = { latitude: 13.0004, longitude: 80.2002 }; // Campus reference coordinates.
const card = 'sg-card space-y-2 p-4';
const input = 'sg-num min-h-[44px] w-full rounded-xl border border-[#E9E9EB] bg-white px-3 py-2 text-[16px] text-[var(--text-primary)] transition-shadow focus:border-[#FF5A00] focus:[box-shadow:var(--sg-ring-orange)]';
const darkInput = 'min-h-[44px] w-full min-w-0 rounded-xl border border-[#E9E9EB] bg-white px-3 py-2 text-[16px] uppercase tracking-widest text-[var(--text-primary)] placeholder:normal-case placeholder:tracking-normal placeholder:text-[#767985] focus:border-[#FF5A00] focus:[box-shadow:var(--sg-ring-orange)]';
const primary = 'w-full !rounded-xl';
const secondary = 'w-full !rounded-xl';

type DiningSpot = {
  venueId: string;
  name: string;
  imageName: string;
  diningType: string;
  address: string;
  tags: string[];
  offer: string;
  avgBillForGroup4INR?: number;
};
const directoryText = (value: unknown, limit: number) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
function diningSpot(venue: DineoutVenue): DiningSpot {
  const name = directoryText(venue.name, 80);
  const dishName = Array.isArray(venue.signatureGroupDishes) && venue.signatureGroupDishes[0]?.name
    ? directoryText(venue.signatureGroupDishes[0].name, 80)
    : '';
  return {
    venueId: directoryText(venue.venueId, 64),
    name,
    imageName: dishName || name,
    diningType: directoryText(venue.diningType, 48),
    address: directoryText(venue.address, 100),
    tags: Array.isArray(venue.ambienceTags) ? venue.ambienceTags.slice(0, 3).map((tag) => directoryText(tag, 28)).filter(Boolean) : [],
    offer: directoryText(venue.studentDiscountBanner, 80),
    avgBillForGroup4INR: typeof venue.avgBillForGroup4INR === 'number' && venue.avgBillForGroup4INR > 0 ? venue.avgBillForGroup4INR : undefined,
  };
}

/** Runs one action at a time and reports its outcome next to the control that started it. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try { await fn(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  return { busy, run, alert: error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null };
}

function CrewForm({ onDone }: { onDone: (id: string) => Promise<void> }) {
  const [tab, setTab] = useState<'create' | 'join'>('create');
  const [value, setValue] = useState('');
  const act = useAction();
  const join = tab === 'join';
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      const r = await apiFetch<CrewResponse>(join ? '/crews/join' : '/crews', { method: 'POST', body: join ? { inviteCode: value } : { name: value.trim() } });
      setValue('');
      await onDone(r.crew.id);
    });
  };
  return (
    <form onSubmit={submit} className={card}>
      <div className="grid grid-cols-2 gap-1" role="group" aria-label="Crew action">
        {(['create', 'join'] as const).map((t) => (
          <button key={t} type="button" aria-pressed={tab === t} onClick={() => { setTab(t); setValue(''); }} className={`sw-btn-ghost sg-press ${secondary} ${tab === t ? 'sg-pill-pop bg-[#FFF3ED] [box-shadow:var(--sg-ring-orange)]' : ''}`}>
            {t === 'create' ? 'Create Crew' : 'Join by Invite Code'}
          </button>
        ))}
      </div>
      <input aria-label={join ? 'Invite code' : 'Crew name'} placeholder={join ? '6-character code' : 'Crew name'} maxLength={join ? 6 : 50} value={value} onChange={(e) => setValue(join ? e.target.value.toUpperCase().trim() : e.target.value)} className={input} />
      <SwiggyButton type="submit" size="touch" className={primary} disabled={act.busy || (join ? value.length !== 6 : !value.trim())}>{join ? 'Join crew' : 'Create crew'}</SwiggyButton>
      {act.alert}
    </form>
  );
}

function Pledge({ crewId, current, available, onDone }: { crewId: string; current: number; available: number; onDone: () => Promise<void> }) {
  const max = Math.max(0, available);
  const [coins, setCoins] = useState(Math.min(current, max));
  const act = useAction();
  const presets: { label: string; v: number }[] = [{ label: '0', v: 0 }, { label: '25', v: Math.min(25, max) }, { label: '50', v: Math.min(50, max) }, { label: 'Max', v: Math.min(max, TABLE_CAP) }];
  return (
    <div className="space-y-2 border-t border-dashed border-[#E9E9EB] pt-3">
      <h2 className="text-sm font-semibold">Your coin pledge</h2>
      <p className="sg-num text-xs text-[#686B78]">{max} available · {current} pledged</p>
      <div className="grid grid-cols-4 gap-2" role="group" aria-label="Pledge presets">
        {presets.map((p) => (
          <button key={p.label} type="button" aria-pressed={coins === p.v} onClick={() => setCoins(p.v)} className={`sg-press sg-num min-h-[44px] rounded-xl border text-sm font-bold transition-colors ${coins === p.v ? 'sg-pill-pop border-[#0F7A55] bg-[#E8F7F0] text-[#0F7A55]' : 'border-[#E9E9EB] bg-white text-[var(--text-primary)]'}`}>{p.label}</button>
        ))}
      </div>
      <input type="range" aria-label="Coins to pledge" min={0} max={max} value={coins} disabled={max === 0} onChange={(e) => setCoins(Number(e.target.value))} className="min-h-[44px] w-full accent-[#0F7A55]" />
      <SwiggyButton type="button" variant="ghost" size="touch" className="sg-num w-full !rounded-xl !bg-[#0F7A55] !text-white hover:!bg-[#0B6246]" disabled={act.busy} onClick={() => act.run(async () => {
        await apiFetch(`/crews/${crewId}/coins`, { method: 'POST', body: { coins }, idempotencyKey: true });
        await onDone();
      })}>Update My Coin Pledge ({coins})</SwiggyButton>
      {act.alert}
    </div>
  );
}

/** One-tap join by invite code, shown on the ticket. */
function JoinInline({ onDone }: { onDone: (id: string) => Promise<void> }) {
  const [code, setCode] = useState('');
  const act = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      const r = await apiFetch<CrewResponse>('/crews/join', { method: 'POST', body: { inviteCode: code } });
      setCode('');
      await onDone(r.crew.id);
    });
  };
  return (
    <form onSubmit={submit} className="space-y-2">
      <div className="flex gap-2">
        <input aria-label="Join by invite code" placeholder="Join by code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.toUpperCase().trim())} className={darkInput} />
        <SwiggyButton type="submit" variant="secondary" size="compact" className="min-h-[44px] shrink-0 !rounded-xl !border-[#0F7A55] !text-[#0F7A55] hover:!bg-[#E8F7F0]" disabled={act.busy || code.length !== 6}>Join</SwiggyButton>
      </div>
      {act.alert}
    </form>
  );
}

function Booking({ booking: b, reserved, onDone }: { booking: BookingDto; reserved: number; onDone: () => Promise<void> }) {
  const [bill, setBill] = useState('1200');
  const act = useAction();
  const paise = rupeesToPaise(bill);
  const short = paise !== null && paise < MIN_BILL_PAISE;
  const post = (path: string, body?: unknown) => act.run(async () => {
    await apiFetch(`/dineout/bookings/${b.id}/${path}`, { method: 'POST', body, idempotencyKey: true });
    await onDone();
  });
  return (
    <li className={`${card} sg-stagger-1`}>
      <AttributionBadge provider="dineout" />
      <h3 className="font-semibold">{b.slot.restaurantName}</h3>
      <p className="text-sm">{new Date(b.slot.reservationTime).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST · {b.slot.guestCount} guests</p>
      <p className="break-all text-xs text-[#686B78]">{b.status} · Ref {b.swiggyOrderId ?? b.id}</p>
      <p className="sg-num text-sm font-bold text-[#0F7A55]">{reserved} coins RESERVED</p>
      {b.status === 'UNCONFIRMED' && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-sm text-[#8A5300]">We could not confirm this booking. Check your Swiggy app before retrying.</p>}
      <label className="flex items-center gap-2 text-xs">Bill ₹<input inputMode="decimal" value={bill} onChange={(e) => setBill(e.target.value)} className={input} /></label>
      {short && <p role="alert" className="text-sm text-[#8A5300]">A minimum ₹1,000 Dineout bill is required to redeem reserved coins.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <SwiggyButton type="button" variant="secondary" size="compact" className={`${secondary} !w-auto min-h-[44px]`} disabled={act.busy || paise === null || short} onClick={() => post('settle', { billPaise: paise })}>Settle Weekend Bill</SwiggyButton>
        <SwiggyButton type="button" variant="ghost" size="touch" className="!rounded-xl border border-[#E9E9EB] bg-white !text-[#686B78] hover:!bg-[#F7F7F8]" disabled={act.busy} onClick={() => post('cancel')}>Mark Cancelled</SwiggyButton>
      </div>
      {act.alert}
    </li>
  );
}

function Dineout({ summary, onBooked }: { summary: CrewSummary; onBooked: () => Promise<void> }) {
  const [query, setQuery] = useState('');
  const [date, setDate] = useState('2026-12-19');
  const [guests, setGuests] = useState(4);
  const [list, setList] = useState<DineoutRestaurant[] | null>(null);
  const [picked, setPicked] = useState<DineoutRestaurant | null>(null);
  const [slots, setSlots] = useState<DineoutSlot[] | null>(null);
  const [weekend, setWeekend] = useState<boolean | null>(null);
  const [slot, setSlot] = useState<DineoutSlot | null>(null);
  const [notice, setNotice] = useState('');
  const act = useAction();
  const coins = Math.min(summary.usableCoinsForTable, TABLE_CAP);
  const reset = () => { setPicked(null); setSlots(null); setSlot(null); };
  useScreenContext('dineout', picked ? `Dineout: ${picked.name} (restaurantId ${picked.restaurantId}), date ${date}, ${guests} guests${slot ? `, selected slot ${slot.time}` : ''}` : 'Dineout: no restaurant picked',
    { id: 'dineout', label: 'Find Dineout places', prompt: 'Find Dineout restaurants near campus' });

  const search = (e: FormEvent) => {
    e.preventDefault(); reset(); setNotice('');
    void act.run(async () => {
      const q = new URLSearchParams({ latitude: String(GEO.latitude), longitude: String(GEO.longitude), query: query.trim() });
      setList((await apiFetch<DineoutSearchResponse>(`/dineout/search?${q}`)).restaurants);
    });
  };
  const loadSlots = (r: DineoutRestaurant, day = date, n = guests) => {
    setPicked(r); setSlots(null); setSlot(null); setNotice('');
    void act.run(async () => {
      const q = new URLSearchParams({ latitude: String(GEO.latitude), longitude: String(GEO.longitude), restaurantId: r.restaurantId, date: day, guestCount: String(n) });
      const res = await apiFetch<DineoutSlotsResponse>(`/dineout/slots?${q}`);
      setSlots(res.slots);
      setWeekend(res.weekend ?? null);
    });
  };
  const book = () => act.run(async () => {
    if (!picked || !slot) return;
    const r = await apiFetch<BookResponse>('/dineout/book', {
      method: 'POST', idempotencyKey: true,
      body: { ...GEO, crewId: summary.crew.id, restaurantId: picked.restaurantId, restaurantName: picked.name, slotId: slot.slot_id, ...(slot.itemId ? { itemId: slot.itemId } : {}), reservationTime: `${date}T${slot.time.padStart(5, '0')}:00+05:30`, guestCount: guests },
    });
    setNotice(r.message ?? `Table ${r.booking.status.toLowerCase()}. ${r.totalCoins} coins reserved.`);
    setSlot(null);
    await onBooked();
  });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2"><h2 className="sg-heading mr-auto text-lg">Weekend Dineout</h2><AttributionBadge provider="dineout" /></div>
      <form onSubmit={search} className={`${card} sg-stagger-1`}>
        <input aria-label="Search restaurants" placeholder="Cuisine or restaurant" maxLength={80} value={query} onChange={(e) => setQuery(e.target.value)} className={input} />
        <div className="flex gap-2">
          <input type="date" aria-label="Date" value={date} onChange={(e) => { setDate(e.target.value); if (picked && e.target.value) loadSlots(picked, e.target.value); }} className={input} />
          <select aria-label="Guests" value={guests} onChange={(e) => { const n = Number(e.target.value); setGuests(n); if (picked) loadSlots(picked, date, n); }} className={input}>
            {[2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n} guests</option>)}
          </select>
        </div>
        <SwiggyButton type="submit" size="touch" className={primary} disabled={act.busy || !date}>Search tables</SwiggyButton>
      </form>
      {act.alert}
      {notice && <p role="status" className="sg-anim-pop rounded-2xl border border-[#0F7A55]/25 bg-[#E8F7F0] p-3 text-sm text-[var(--text-primary)]">{notice}</p>}
      {list?.length === 0 && <p className="text-sm">No restaurants matched. Try another search.</p>}
      {list?.map((r) => {
        const sel = picked?.restaurantId === r.restaurantId;
        return (
          <div key={r.restaurantId} className="sg-stagger-2"><div className={`${card} sg-card-hover space-y-3 ${sel ? 'ring-2 ring-[#FF5A00]' : ''}`}>
            <button type="button" disabled={act.busy} aria-pressed={sel} onClick={() => loadSlots(r)} className="sg-press flex min-h-[44px] w-full gap-3 text-left">
              <DishThumbnail id={r.restaurantId} name={r.name} size={72} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-bold text-[var(--text-primary)]">{r.name}</span>
                <span className="mt-0.5 block truncate text-xs text-[#686B78]">{r.cuisines?.join(', ')}{r.distanceKm !== undefined ? ` · ${r.distanceKm} km` : ''}</span>
                <span className="mt-1 flex flex-wrap items-center gap-2">
                  {r.rating ? <span className="inline-flex items-center gap-0.5 sg-num rounded-md bg-[#0F7A55] px-1.5 py-0.5 text-xs font-bold text-white">★ {r.rating}</span> : null}
                  {r.priceForTwoPaise ? <span className="sg-num text-xs text-[#686B78]">{formatInr(r.priceForTwoPaise)} for two</span> : null}
                </span>
              </span>
            </button>
            {sel && (
              <div className="space-y-2">
                {act.busy && !slots && <div className="sg-shimmer h-11 rounded-xl" aria-label="Loading slots" />}
                {slots && slots.length > 0 && weekend !== null && (
                  <p className={`rounded-xl p-2 text-xs ${weekend ? 'bg-[#E8F7F0] text-[#0F7A55]' : 'bg-amber-50 text-[#8A5300]'}`}>
                    {weekend ? 'Weekend date: quiet-hour slots (2:30–6:30 pm, after 9:30 pm) are highlighted for the best value.' : 'This is a weekday. Coins are meant for weekend tables, so pick a Saturday or Sunday.'}
                  </p>
                )}
                {slots?.length === 0 && <p role="status" className="rounded-xl bg-[#F7F7F8] p-3 text-sm text-[#686B78]">No slots here. Try another date or a quiet-hour window (2:30–6:30 pm, or after 9:30 pm).</p>}
                {slots && slots.length > 0 && (
                  <div className="flex flex-wrap gap-2" role="group" aria-label="Time slots">
                    {slots.map((s) => {
                      const good = s.recommendedQuietHour || !!weekend;
                      const on = slot?.slot_id === s.slot_id;
                      return (
                        <button key={s.slot_id} type="button" aria-pressed={on} onClick={() => setSlot(s)} className={`sg-press sg-num min-h-[44px] rounded-xl border px-3 py-2 text-left text-sm font-bold transition-colors ${on ? 'sg-pill-pop border-[#FF5A00] bg-[#FF5A00] hover:bg-[#FF6A00] text-white [box-shadow:var(--sg-ring-orange)]' : good ? 'border-[#0F7A55] bg-[#E8F7F0] text-[#0F7A55]' : 'border-[#E9E9EB] bg-white text-[var(--text-primary)]'}`}>
                          {s.time}
                          {s.recommendedQuietHour && <span className="block text-[10px] font-semibold uppercase">Quiet-Hour Value</span>}
                          {s.seatsLeft !== undefined && <span className="block text-[10px] font-medium opacity-80">{s.seatsLeft} seats left</span>}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div></div>
        );
      })}
      {picked && slot && (
        <div className="fixed inset-0 z-backdrop flex items-end justify-center bg-[#1B0D0B]/50">
          <button type="button" aria-label="Dismiss" className="absolute inset-0 cursor-default" onClick={() => setSlot(null)} />
          <div role="dialog" aria-label="Confirm booking" className="animate-sheet-up relative z-sheet max-h-[80vh] w-full max-w-md space-y-3 overflow-y-auto rounded-t-3xl bg-white p-5 shadow-sw-float">
            <div className="mx-auto h-1 w-10 rounded-full bg-[#E9E9EB]" />
            <div className="flex items-center gap-3">
              <DishThumbnail id={picked.restaurantId} name={picked.name} size={56} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-bold text-[var(--text-primary)]">{picked.name}</p>
                <p className="sg-num text-sm text-[#686B78]">{date} at {slot.time} IST · {guests} guests</p>
              </div>
            </div>
            <AttributionBadge provider="dineout" />
            {slot.quietHourRationale && <p className="rounded-xl bg-[#E8F7F0] p-2 text-xs text-[#0F7A55]">{slot.quietHourRationale}</p>}
            <p className="sg-num text-sm font-bold text-[#0F7A55]">{coins} coins to reserve (max {TABLE_CAP})</p>
            {act.alert}
            <SwiggyButton type="button" size="touch" className={`${primary} min-h-[48px]`} disabled={act.busy} onClick={book}>{act.busy ? 'Booking…' : 'Confirm Table Booking'}</SwiggyButton>
            <SwiggyButton type="button" variant="secondary" size="touch" onClick={() => setSlot(null)} className={secondary}>Close</SwiggyButton>
          </div>
        </div>
      )}
    </div>
  );
}

export default function CrewPage() {
  const { me, loading } = useMe();
  const allowed = !!(me?.verified && me.crewConsent);
  const [crews, setCrews] = useState<CrewSummary[] | null>(null);
  const [activeId, setActiveId] = useState('');
  const [available, setAvailable] = useState<number | null>(null);
  const [switching, setSwitching] = useState(false);
  const [copied, setCopied] = useState('');
  const [error, setError] = useState('');
  const [directory, setDirectory] = useState<DiningSpot[]>([]);
  useEffect(() => {
    let cancelled = false;
    void fetchCatalogDineout({ limit: 6 }).then((result) => {
      if (cancelled || !Array.isArray(result.venues)) return;
      setDirectory(result.venues.slice(0, 6).filter((venue) => venue && typeof venue === 'object').map(diningSpot).filter((spot) => spot.name));
    }).catch(() => { /* Keep the crew page usable if the optional directory is unavailable. */ });
    return () => { cancelled = true; };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const [c, w] = await Promise.all([apiFetch<CrewsResponse>('/crews'), apiFetch<WalletDto>('/wallet')]);
      setCrews(c.crews); setAvailable(w.availableCoins); setError('');
    } catch (e) { setError(errorMessage(e)); }
  }, []);
  useEffect(() => { if (allowed) void refresh(); }, [allowed, refresh]);

  if (loading) return <div role="status" aria-label="Loading crew" className="space-y-3 pt-4"><div className="sg-shimmer h-40 rounded-2xl" /><div className="sg-shimmer h-24 rounded-2xl" /></div>;
  if (!allowed) return (
    <section className="space-y-3 pt-4"><h1 className="sg-heading text-2xl">Crew</h1>
      <ConsentBanner message="Verify your student account and turn on Drop Crew & Weekend Dineout consent to use crews." /></section>
  );

  const summary = crews?.find((c) => c.crew.id === activeId) ?? crews?.[0];
  const mine = summary?.members.find((m) => m.isSelf);
  const active = summary?.bookings.filter((b) => b.status === 'CONFIRMED' || b.status === 'UNCONFIRMED' || b.status === 'PENDING') ?? [];
  const onJoined = async (id: string) => { await refresh(); setActiveId(id); setSwitching(false); };

  return (
    <section className="space-y-4 pt-4">
      <header className="sg-card sg-stagger-1 space-y-2 border-[#0F7A55]/20 bg-gradient-to-br from-[#E8F7F0] to-white p-5">
        <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-[#0F7A55]">Swiggy Dineout</p>
        <h1 className="sg-heading text-2xl">Drop Crew</h1>
        <AttributionBadge provider="dineout" />
        <div className="flex flex-wrap items-center gap-2" aria-label="Your consents">
          <span className={`inline-flex min-h-[28px] items-center rounded-full border px-2.5 text-[11px] font-bold ${me?.crewConsent ? 'border-[#0F7A55]/30 bg-[#E8F7F0] text-[#0F7A55]' : 'border-[#E9E9EB] bg-[#F7F7F8] text-[#686B78]'}`}>Crew &amp; Dineout consent · {me?.crewConsent ? 'On' : 'Off'}</span>
          <span className={`inline-flex min-h-[28px] items-center rounded-full border px-2.5 text-[11px] font-bold ${me?.poolConsent ? 'border-[#0F7A55]/30 bg-[#E8F7F0] text-[#0F7A55]' : 'border-[#E9E9EB] bg-[#F7F7F8] text-[#686B78]'}`}>Pool matching · {me?.poolConsent ? 'On' : 'Off'}</span>
        </div>
        {crews && summary && (
          <div className="mt-3 space-y-3 rounded-2xl border border-[#E9E9EB] bg-white p-4">
            {crews.length > 1 && (
              <select aria-label="Your crews" value={summary.crew.id} onChange={(e) => setActiveId(e.target.value)} className={input}>
                {crews.map((c) => <option key={c.crew.id} value={c.crew.id}>{c.crew.name}</option>)}
              </select>
            )}
            <h2 className="sg-heading text-lg">{summary.crew.name}</h2>
            <button type="button" aria-label={`Copy invite code ${summary.crew.inviteCode}`} className={`sg-press flex min-h-[56px] w-full items-center justify-between gap-2 rounded-xl border border-dashed border-[#0F7A55] bg-[#E8F7F0] px-4 py-3 ${copied === summary.crew.inviteCode ? 'sg-pill-pop' : ''}`} onClick={() => navigator.clipboard?.writeText(summary.crew.inviteCode).then(() => setCopied(summary.crew.inviteCode), () => setCopied(''))}>
              <span className="min-w-0 truncate font-mono text-xl font-bold tracking-[0.3em] text-[#0F7A55]">{summary.crew.inviteCode}</span>
              <span className={`shrink-0 text-xs font-bold ${copied === summary.crew.inviteCode ? 'text-[#0F7A55]' : 'text-[#686B78]'}`}>{copied === summary.crew.inviteCode ? 'Copied ✓' : 'Tap to copy'}</span>
            </button>
            <JoinInline onDone={onJoined} />
            <ul className="flex flex-wrap gap-2" aria-label="Crew members">
              {summary.members.map((m, i) => (
                <li key={`${summary.crew.id}:${i}`} className="flex min-h-[32px] items-center gap-2 rounded-full bg-[#F7F7F8] py-1 pl-1 pr-3 text-xs font-semibold text-[var(--text-primary)]">
                  <span aria-hidden="true" className="flex h-6 w-6 items-center justify-center rounded-full bg-[#0F7A55] text-[11px] font-bold text-white">{m.isSelf ? 'Y' : m.handle.slice(-1)}</span>
                  {m.handle}<span className="sg-num text-[#686B78]">{m.approvedCoins}c</span>
                </li>
              ))}
            </ul>
            <div>
              <meter className="h-2 w-full accent-[#0F7A55]" min={0} max={summary.tableCap} value={summary.usableCoinsForTable} aria-label="Combined table coins" />
              <p className="sg-num mt-1 text-sm font-bold text-[#0F7A55]">{summary.usableCoinsForTable} / {summary.tableCap} coins per table</p>
            </div>
            {available !== null && <Pledge key={`${summary.crew.id}:${mine?.approvedCoins}:${available}`} crewId={summary.crew.id} current={mine?.approvedCoins ?? 0} available={available} onDone={refresh} />}
            <button type="button" className="sg-press inline-flex min-h-[44px] w-full items-center justify-center text-xs font-bold text-[#FF5A00] underline hover:text-[#FF6A00]" onClick={() => setSwitching(!switching)}>{switching ? 'Close' : 'Create another crew'}</button>
          </div>
        )}
      </header>
      {directory.length > 0 && (
        <section aria-labelledby="campus-dining-title" className="w-full space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="campus-dining-title" className="sg-heading text-lg">Campus dining spots</h2>
            <p className="text-xs text-[#686B78]">Browse dining spots and offers</p>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {directory.map((spot, index) => (
              <article key={spot.venueId || index} className="pl-card flex flex-col overflow-hidden transition-all duration-200 hover:-translate-y-0.5 hover:shadow-sw-float">
                <div className="relative">
                  <Photo name={spot.imageName} className="aspect-[16/10] w-full" />
                  {spot.diningType && (
                    <span className="pl-badge left-2.5 top-2.5">{spot.diningType}</span>
                  )}
                </div>
                <div className="flex flex-1 flex-col gap-2.5 p-4">
                  <div>
                    <h3 className="line-clamp-1 font-display text-base font-extrabold text-[var(--text-primary)]">{spot.name}</h3>
                    {spot.address && (
                      <p className="mt-0.5 flex items-start gap-1 text-xs text-[#686B78]">
                        <Icon name="pin" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                        <span className="line-clamp-2">{spot.address}</span>
                      </p>
                    )}
                  </div>
                  {spot.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {spot.tags.map((tag) => (
                        <span key={tag} className="rounded-full bg-peach-100 px-2.5 py-0.5 text-[11px] font-bold text-cocoa-soft">
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}
                  {spot.offer && (
                    <div className="rounded-xl border border-peach-200 bg-peach-50 px-3 py-2 text-xs font-semibold text-[#8A5300]">
                      <span className="font-extrabold text-[#FF5A00]">Offer · </span>{spot.offer}
                    </div>
                  )}
                  <div className="mt-auto flex items-center justify-between gap-2 border-t border-[#E9E9EB] pt-2.5 text-xs text-[#686B78]">
                    <span className="sg-num font-semibold">
                      Min. bill ₹{Math.round(MIN_BILL_PAISE / 100)}
                      {spot.avgBillForGroup4INR ? ` · ~₹${spot.avgBillForGroup4INR} for 4` : ''}
                    </span>
                    {spot.venueId && (
                      <Link href={`/menu/${spot.venueId}`} className="inline-flex min-h-[36px] items-center rounded-full bg-[#FF5A00] px-3.5 py-1.5 text-xs font-extrabold text-white transition hover:bg-[#FF6A00]">
                        View menu
                      </Link>
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
      {error && <p role="alert" className="text-sm text-red-700">{error} <SwiggyButton type="button" variant="secondary" size="compact" className={`${secondary} min-h-[44px]`} onClick={() => void refresh()}>Retry</SwiggyButton></p>}
      {crews && !summary && <CrewForm onDone={onJoined} />}
      {summary && (
        <>
          {switching && <CrewForm onDone={onJoined} />}
          {active.length > 0 && (
            <ul className="space-y-3">
              {active.map((b) => <Booking key={b.id} booking={b} onDone={refresh} reserved={summary.redemptions.filter((r) => r.bookingId === b.id && r.state === 'RESERVED').reduce((n, r) => n + r.coins, 0)} />)}
            </ul>
          )}
          <Dineout key={summary.crew.id} summary={summary} onBooked={refresh} />
        </>
      )}
    </section>
  );
}