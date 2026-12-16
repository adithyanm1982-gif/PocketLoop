'use client';
import { useScreenContext } from '@/components/AssistantPageContext';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { MIN_BILL_PAISE, TABLE_CAP } from '@pocketloop/shared';
import { AttributionBadge } from '@/components/AttributionBadge';
import { ConsentBanner } from '@/components/ConsentBanner';
import { DishThumbnail } from '@/components/DishThumbnail';
import { useMe } from '@/components/MeProvider';
import { SimulatedBadge } from '@/components/SimulatedBadge';
import { apiFetch, errorMessage, formatInr, rupeesToPaise } from '@/lib/api';
import type { BookingDto, BookResponse, CrewResponse, CrewsResponse, CrewSummary, DineoutRestaurant, DineoutSearchResponse, DineoutSlot, DineoutSlotsResponse, WalletDto } from '@/lib/types';

const GEO = { latitude: 13.0004, longitude: 80.2002 }; // demo campus (fixtures)
const card = 'space-y-2 rounded-2xl bg-white p-4 shadow-sw-card';
const input = 'w-full rounded-xl border border-stone-200 bg-white px-3 py-2 text-sm text-swiggy-ink';
const darkInput = 'w-full rounded-xl border border-white/15 bg-white/10 px-3 py-2 text-sm uppercase tracking-widest text-white placeholder:normal-case placeholder:tracking-normal placeholder:text-white/40';
const primary = 'sw-btn w-full';
const secondary = 'sw-btn-ghost w-full';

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
          <button key={t} type="button" aria-pressed={tab === t} onClick={() => { setTab(t); setValue(''); }} className={`${secondary} ${tab === t ? 'border-swiggy-orange text-swiggy-orange' : ''}`}>
            {t === 'create' ? 'Create Crew' : 'Join by Invite Code'}
          </button>
        ))}
      </div>
      <input aria-label={join ? 'Invite code' : 'Crew name'} placeholder={join ? '6-character code' : 'Crew name'} maxLength={join ? 6 : 50} value={value} onChange={(e) => setValue(join ? e.target.value.toUpperCase().trim() : e.target.value)} className={input} />
      <button className={primary} disabled={act.busy || (join ? value.length !== 6 : !value.trim())}>{join ? 'Join crew' : 'Create crew'}</button>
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
    <div className="space-y-2 border-t border-dashed border-white/20 pt-3">
      <h2 className="flex items-center gap-2 text-sm font-semibold">Your coin pledge <SimulatedBadge /></h2>
      <p className="text-xs text-white/70">{max} available · {current} pledged</p>
      <div className="grid grid-cols-4 gap-2" role="group" aria-label="Pledge presets">
        {presets.map((p) => (
          <button key={p.label} type="button" aria-pressed={coins === p.v} onClick={() => setCoins(p.v)} className={`sw-tap rounded-xl border py-1.5 text-sm font-bold ${coins === p.v ? 'border-dineout-gold bg-dineout-gold text-dineout-plum' : 'border-white/20 text-white'}`}>{p.label}</button>
        ))}
      </div>
      <input type="range" aria-label="Coins to pledge" min={0} max={max} value={coins} disabled={max === 0} onChange={(e) => setCoins(Number(e.target.value))} className="w-full accent-[#E6B86A]" />
      <button type="button" className="sw-tap w-full rounded-xl bg-dineout-gold px-4 py-2.5 text-sm font-bold text-dineout-plum disabled:opacity-50" disabled={act.busy} onClick={() => act.run(async () => {
        await apiFetch(`/crews/${crewId}/coins`, { method: 'POST', body: { coins }, idempotencyKey: true });
        await onDone();
      })}>Update My Coin Pledge ({coins})</button>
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
        <button className="sw-tap shrink-0 rounded-xl border border-dineout-gold px-4 text-sm font-bold text-dineout-gold disabled:opacity-50" disabled={act.busy || code.length !== 6}>Join</button>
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
    <li className={`${card} animate-fade-slide`}>
      <AttributionBadge provider="dineout" />
      <h3 className="font-semibold">{b.slot.restaurantName}</h3>
      <p className="text-sm">{new Date(b.slot.reservationTime).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST · {b.slot.guestCount} guests</p>
      <p className="break-all text-xs text-swiggy-muted">{b.status} · Ref {b.swiggyOrderId ?? b.id}</p>
      <p className="flex items-center gap-2 text-sm">{reserved} coins RESERVED <SimulatedBadge /></p>
      {b.status === 'UNCONFIRMED' && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900">We could not confirm this booking. Check your Swiggy app before retrying.</p>}
      <label className="flex items-center gap-2 text-xs">Bill ₹<input inputMode="decimal" value={bill} onChange={(e) => setBill(e.target.value)} className={input} /></label>
      {short && <p role="alert" className="text-sm text-amber-800">A minimum ₹1,000 Dineout bill is required to redeem reserved coins.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={`${secondary} sw-tap`} disabled={act.busy || paise === null || short} onClick={() => post('settle', { billPaise: paise })}>Simulator: Settle Weekend Bill</button>
        <SimulatedBadge />
        <button type="button" className="sw-tap inline-flex items-center justify-center rounded-xl border border-stone-300 px-4 py-2.5 text-sm font-bold text-swiggy-muted disabled:opacity-50" disabled={act.busy} onClick={() => post('cancel')}>Mark Cancelled</button>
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
      <div className="flex flex-wrap items-center gap-2"><h2 className="mr-auto text-lg font-bold text-swiggy-ink">Weekend Dineout</h2><AttributionBadge provider="dineout" /></div>
      <form onSubmit={search} className={card}>
        <input aria-label="Search restaurants" placeholder="Cuisine or restaurant" maxLength={80} value={query} onChange={(e) => setQuery(e.target.value)} className={input} />
        <div className="flex gap-2">
          <input type="date" aria-label="Date" value={date} onChange={(e) => { setDate(e.target.value); if (picked && e.target.value) loadSlots(picked, e.target.value); }} className={input} />
          <select aria-label="Guests" value={guests} onChange={(e) => { const n = Number(e.target.value); setGuests(n); if (picked) loadSlots(picked, date, n); }} className={input}>
            {[2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n} guests</option>)}
          </select>
        </div>
        <button className={`${primary} sw-tap`} disabled={act.busy || !date}>Search tables</button>
      </form>
      {act.alert}
      {notice && <p role="status" className="animate-pop-in rounded-2xl bg-swiggy-orange-soft p-3 text-sm text-swiggy-ink">{notice}</p>}
      {list?.length === 0 && <p className="text-sm">No restaurants matched. Try another search.</p>}
      {list?.map((r) => {
        const sel = picked?.restaurantId === r.restaurantId;
        return (
          <div key={r.restaurantId} className={`${card} animate-fade-slide space-y-3 ${sel ? 'ring-2 ring-swiggy-orange' : ''}`}>
            <button type="button" disabled={act.busy} aria-pressed={sel} onClick={() => loadSlots(r)} className="sw-tap flex w-full gap-3 text-left">
              <DishThumbnail id={r.restaurantId} name={r.name} size={72} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-bold text-swiggy-ink">{r.name}</span>
                <span className="mt-0.5 block truncate text-xs text-swiggy-muted">{r.cuisines?.join(', ')}{r.distanceKm !== undefined ? ` · ${r.distanceKm} km` : ''}</span>
                <span className="mt-1 flex flex-wrap items-center gap-2">
                  {r.rating ? <span className="inline-flex items-center gap-0.5 rounded-md bg-swiggy-green px-1.5 py-0.5 text-xs font-bold text-white">★ {r.rating}</span> : null}
                  {r.priceForTwoPaise ? <span className="text-xs text-swiggy-muted">{formatInr(r.priceForTwoPaise)} for two</span> : null}
                </span>
              </span>
            </button>
            {sel && (
              <div className="space-y-2">
                {act.busy && !slots && <div className="animate-shimmer h-10 rounded-xl bg-stone-100" aria-label="Loading slots" />}
                {slots && slots.length > 0 && weekend !== null && (
                  <p className={`rounded-xl p-2 text-xs ${weekend ? 'bg-swiggy-green-soft text-swiggy-green' : 'bg-amber-50 text-amber-900'}`}>
                    {weekend ? 'Weekend date: quiet-hour slots (2:30–6:30 pm, after 9:30 pm) are highlighted for the best value.' : 'This is a weekday. Coins are meant for weekend tables, so pick a Saturday or Sunday.'}
                  </p>
                )}
                {slots?.length === 0 && <p role="status" className="rounded-xl bg-stone-50 p-3 text-sm text-swiggy-muted">No slots here. Try another date or a quiet-hour window (2:30–6:30 pm, or after 9:30 pm).</p>}
                {slots && slots.length > 0 && (
                  <div className="flex flex-wrap gap-2" role="group" aria-label="Time slots">
                    {slots.map((s) => {
                      const good = s.recommendedQuietHour || !!weekend;
                      const on = slot?.slot_id === s.slot_id;
                      return (
                        <button key={s.slot_id} type="button" aria-pressed={on} onClick={() => setSlot(s)} className={`sw-tap rounded-xl border px-3 py-2 text-left text-sm font-bold ${on ? 'border-swiggy-orange bg-swiggy-orange text-white' : good ? 'border-swiggy-green bg-swiggy-green-soft text-swiggy-green' : 'border-stone-200 bg-white text-swiggy-ink'}`}>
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
          </div>
        );
      })}
      {picked && slot && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60">
          <button type="button" aria-label="Dismiss" className="absolute inset-0 cursor-default" onClick={() => setSlot(null)} />
          <div role="dialog" aria-label="Confirm booking" className="animate-sheet-up relative max-h-[80vh] w-full max-w-md space-y-3 overflow-y-auto rounded-t-3xl bg-white p-5 shadow-sw-float">
            <div className="mx-auto h-1 w-10 rounded-full bg-stone-300" />
            <div className="flex items-center gap-3">
              <DishThumbnail id={picked.restaurantId} name={picked.name} size={56} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-bold text-swiggy-ink">{picked.name}</p>
                <p className="text-sm text-swiggy-muted">{date} at {slot.time} IST · {guests} guests</p>
              </div>
            </div>
            <AttributionBadge provider="dineout" />
            {slot.quietHourRationale && <p className="rounded-xl bg-swiggy-green-soft p-2 text-xs text-swiggy-green">{slot.quietHourRationale}</p>}
            <p className="flex items-center gap-2 text-sm">{coins} coins to reserve (max {TABLE_CAP}) <SimulatedBadge /></p>
            {act.alert}
            <button type="button" className={`${primary} sw-tap`} disabled={act.busy} onClick={book}>{act.busy ? 'Booking…' : 'Confirm Table Booking'}</button>
            <button type="button" onClick={() => setSlot(null)} className={`${secondary} sw-tap`}>Close</button>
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

  const refresh = useCallback(async () => {
    try {
      const [c, w] = await Promise.all([apiFetch<CrewsResponse>('/crews'), apiFetch<WalletDto>('/wallet')]);
      setCrews(c.crews); setAvailable(w.availableCoins); setError('');
    } catch (e) { setError(errorMessage(e)); }
  }, []);
  useEffect(() => { if (allowed) void refresh(); }, [allowed, refresh]);

  if (loading) return <p role="status" className="pt-4 text-sm">Loading…</p>;
  if (!allowed) return (
    <section className="space-y-3 pt-4"><h1 className="text-2xl font-bold text-swiggy-ink">Crew</h1>
      <ConsentBanner message="Verify your student account and turn on Drop Crew & Weekend Dineout consent to use crews." /></section>
  );

  const summary = crews?.find((c) => c.crew.id === activeId) ?? crews?.[0];
  const mine = summary?.members.find((m) => m.isSelf);
  const active = summary?.bookings.filter((b) => b.status === 'CONFIRMED' || b.status === 'UNCONFIRMED' || b.status === 'PENDING') ?? [];
  const onJoined = async (id: string) => { await refresh(); setActiveId(id); setSwitching(false); };

  return (
    <section className="space-y-4 pt-4">
      <header className="animate-fade-slide space-y-2 rounded-2xl bg-gradient-to-br from-[#1E112A] via-[#2C183E] to-[#160D1F] p-5 text-white shadow-sw-float">
        <p className="text-xs font-bold uppercase tracking-[0.2em] text-dineout-gold">Swiggy Dineout</p>
        <h1 className="text-2xl font-bold">Drop Crew</h1>
        <div className="flex flex-wrap items-center gap-2"><AttributionBadge provider="dineout" /><SimulatedBadge /></div>
        {crews && summary && (
          <div className="mt-3 space-y-3 rounded-2xl border border-dineout-gold/30 bg-white/5 p-4">
            {crews.length > 1 && (
              <select aria-label="Your crews" value={summary.crew.id} onChange={(e) => setActiveId(e.target.value)} className={`${input} text-swiggy-ink`}>
                {crews.map((c) => <option key={c.crew.id} value={c.crew.id}>{c.crew.name}</option>)}
              </select>
            )}
            <h2 className="text-lg font-bold">{summary.crew.name}</h2>
            <button type="button" aria-label={`Copy invite code ${summary.crew.inviteCode}`} className="sw-tap flex w-full items-center justify-between rounded-xl border border-dashed border-dineout-gold px-4 py-3" onClick={() => navigator.clipboard?.writeText(summary.crew.inviteCode).then(() => setCopied(summary.crew.inviteCode), () => setCopied(''))}>
              <span className="font-mono text-xl font-bold tracking-[0.3em] text-dineout-gold">{summary.crew.inviteCode}</span>
              <span className={`text-xs font-bold ${copied === summary.crew.inviteCode ? 'animate-pop-in text-emerald-300' : 'text-white/70'}`}>{copied === summary.crew.inviteCode ? 'Copied ✓' : 'Tap to copy'}</span>
            </button>
            <JoinInline onDone={onJoined} />
            <ul className="flex flex-wrap gap-2" aria-label="Crew members">
              {summary.members.map((m, i) => (
                <li key={`${summary.crew.id}:${i}`} className="flex items-center gap-2 rounded-full bg-white/10 py-1 pl-1 pr-3 text-xs font-semibold">
                  <span aria-hidden="true" className="flex h-6 w-6 items-center justify-center rounded-full bg-dineout-gold text-[11px] font-bold text-dineout-plum">{m.isSelf ? 'Y' : m.handle.slice(-1)}</span>
                  {m.handle}<span className="text-white/60">{m.approvedCoins}c</span>
                </li>
              ))}
            </ul>
            <div>
              <meter className="h-2 w-full" min={0} max={summary.tableCap} value={summary.usableCoinsForTable} aria-label="Combined table coins" />
              <p className="mt-1 text-sm font-semibold text-dineout-gold">{summary.usableCoinsForTable} / {summary.tableCap} coins per table</p>
            </div>
            {available !== null && <Pledge key={`${summary.crew.id}:${mine?.approvedCoins}:${available}`} crewId={summary.crew.id} current={mine?.approvedCoins ?? 0} available={available} onDone={refresh} />}
            <button type="button" className="sw-tap w-full text-xs font-semibold text-white/70 underline" onClick={() => setSwitching(!switching)}>{switching ? 'Close' : 'Create another crew'}</button>
          </div>
        )}
      </header>
      {error && <p role="alert" className="text-sm text-red-700">{error} <button type="button" className={secondary} onClick={() => void refresh()}>Retry</button></p>}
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
