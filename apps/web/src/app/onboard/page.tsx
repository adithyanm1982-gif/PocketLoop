'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { API_URL, ApiClientError, apiFetch, errorMessage } from '@/lib/api';
import type { MeDto, ToolsStatus } from '@/lib/types';
import { SimulatedBadge } from '@/components/SimulatedBadge';
import { useMe } from '@/components/MeProvider';
import { SwiggyButton } from '@/components/swiggy-ui/SwiggyButton';
import { fetchCatalogSummary, fetchCatalogDeals, type CatalogSummary, type Coupon } from '@/lib/catalog-api';

const GATES = ['Main Gate', 'North Hostel Gate', 'South Hostel Gate', 'Library Gate'] as const;
const EDU = /^[^\s@]+@[^\s@]+\.(edu|ac\.in)$/i;
const ROLL = /^[A-Z]{2,4}\d{2}[A-Z]?\d{2,5}$/i;
const MOCK_STUDENTS = ['student_1', 'student_2', 'student_3'] as const;

function Step({ n, title, done, badge, children }: { n: number; title: string; done?: boolean; badge?: ReactNode; children: ReactNode }) {
  return (
    <section className={`sg-card sg-stagger-${Math.min(n + 1, 6)} p-4`}>
      <header className="mb-3 flex min-w-0 flex-wrap items-center gap-2">
        <span className={`sg-num flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold transition-colors ${done ? 'bg-[var(--veg-green-ink)] text-white' : 'bg-[var(--bg-surface-subtle)] text-[var(--text-muted)]'}`}>{done ? '✓' : n}</span>
        <h2 className="min-w-0 text-sm font-extrabold text-[var(--text-heading)]">{title}</h2>
        {badge}
      </header>
      {children}
    </section>
  );
}

function Toggle({ label, desc, on, onChange }: { label: string; desc: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className={`flex items-start gap-2 rounded-xl border p-3 transition-colors ${on ? 'border-[#0F7A55]/30 bg-[var(--sg-green-tint)]' : 'border-[var(--border-default)] bg-white'}`}>
      <div className="min-w-0 flex-1 pt-1.5">
        <p className="text-sm font-bold text-[var(--text-primary)]">{label}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-muted)]">{desc}</p>
        <p className={`mt-1 text-[11px] font-bold ${on ? 'text-[var(--veg-green-ink)]' : 'text-[var(--text-muted)]'}`}>{on ? 'On' : 'Off'}</p>
      </div>
      <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
        className="sg-press flex h-11 w-[52px] shrink-0 items-center justify-center rounded-full">
        <span className={`relative block h-7 w-12 rounded-full transition-colors duration-200 ${on ? 'bg-[var(--veg-green-ink)]' : 'bg-[#767985]'}`}>
          <span className={`absolute left-0.5 top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${on ? 'translate-x-5' : 'translate-x-0'}`} />
        </span>
      </button>
    </div>
  );
}

export default function OnboardPage() {
  const router = useRouter();
  const { me, loading, refresh, setMe } = useMe();
  const [mode, setMode] = useState<string | null>(null);
  const [studentId, setStudentId] = useState('');
  const [hostel, setHostel] = useState('');
  const [gate, setGate] = useState('');
  const [pool, setPool] = useState(false);
  const [crew, setCrew] = useState(false);
  const [busy, setBusy] = useState<'save' | 'verify' | 'delete' | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [coverage, setCoverage] = useState<CatalogSummary['counts'] | null>(null);
  const [couponPreviews, setCouponPreviews] = useState<Pick<Coupon, 'title'>[]>([]);

  useEffect(() => {
    let cancelled = false;
    void Promise.allSettled([
      fetchCatalogSummary(),
      fetchCatalogDeals({ section: 'coupons' }),
    ]).then(([summary, deals]) => {
      if (cancelled) return;
      // Silent fallback: onboarding stays usable offline or with an empty catalog.
      if (summary.status === 'fulfilled' && summary.value.counts && Object.values(summary.value.counts).some((count) => count > 0)) {
        setCoverage(summary.value.counts);
      }
      if (deals.status === 'fulfilled' && deals.value.coupons?.length) {
        // Titles only; no coupon applicability IDs enter account/order mutations.
        setCouponPreviews(deals.value.coupons.slice(0, 3).map(({ title }) => ({ title })));
      }
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    apiFetch<ToolsStatus>('/tools/status', { skipAuthRedirect: true }).then((s) => setMode(s.mode), () => setMode(null));
  }, []);

  // seed the form once per signed-in user
  useEffect(() => {
    if (!me) return;
    setHostel(me.hostelBlock ?? '');
    setGate(me.gate ?? '');
    setPool(me.poolConsent);
    setCrew(me.crewConsent);
  }, [me?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const signedIn = !!me;
  const isMock = mode === 'mock';

  function validate(requireVerifyInput: boolean): string | null {
    if (!hostel.trim()) return 'Enter your hostel block (step 3), e.g. Cauvery Hostel.';
    if (hostel.trim().length > 40) return 'Hostel block must be 40 characters or fewer.';
    if (!gate) return 'Choose your campus gate (step 3).';
    const id = studentId.trim();
    if (requireVerifyInput && !id) return 'Enter your campus email or roll number, or use the one-tap mock verify.';
    if (id && !EDU.test(id) && !ROLL.test(id)) return 'Use a campus email ending in .edu or .ac.in, or a roll number like CS24B012.';
    return null;
  }

  async function put(extra: { verifyStudent?: boolean; studentEmailOrRoll?: string }, kind: 'save' | 'verify', okText: string) {
    setMsg(null);
    setBusy(kind);
    try {
      const r = await apiFetch<{ user: MeDto }>('/me', {
        method: 'PUT',
        body: { hostelBlock: hostel.trim(), gate, poolConsent: pool, crewConsent: crew, ...extra },
      });
      setMe(r.user);
      setMsg({ kind: 'ok', text: okText });
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof ApiClientError && e.is('VALIDATION_ERROR') ? 'The server rejected some details. Please check each field.' : errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }

  function verify(mock: boolean) {
    const err = validate(!mock);
    if (err) return setMsg({ kind: 'err', text: err });
    void put(mock ? { verifyStudent: true } : { studentEmailOrRoll: studentId.trim() }, 'verify', 'Student Rewards verified (simulated).');
  }

  function save() {
    const err = validate(false);
    if (err) return setMsg({ kind: 'err', text: err });
    const id = studentId.trim();
    void put(id ? { studentEmailOrRoll: id } : {}, 'save', 'Profile saved.');
  }

  async function logout() {
    await apiFetch('/auth/logout', { method: 'POST', skipAuthRedirect: true }).catch(() => undefined);
    setMe(null);
    setMsg(null);
    await refresh();
  }

  async function deleteAccount() {
    setBusy('delete');
    setMsg(null);
    try {
      await apiFetch('/me', { method: 'DELETE' });
      setMe(null);
      setConfirmDelete(false);
      setMsg({ kind: 'ok', text: 'Your account and data were erased.' });
      router.replace('/onboard');
    } catch (e) {
      setMsg({ kind: 'err', text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }

  const ready = !!me && me.verified && me.poolConsent;
  const input = 'min-h-[44px] w-full rounded-xl border border-[var(--border-default)] bg-white px-3 py-2 text-[16px] text-[var(--text-primary)] transition-shadow placeholder:text-[#686B78] focus:border-[var(--swiggy-orange)] focus:[box-shadow:var(--sg-ring-orange)] disabled:bg-[var(--bg-surface-subtle)]';
  const btn = 'sg-press inline-flex min-h-[44px] items-center justify-center rounded-xl px-3 py-2.5 text-sm font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50';

  return (
    <section className="space-y-3.5 pb-4 pt-4">
      <div className="sg-stagger-1 relative isolate overflow-hidden rounded-2xl border border-[var(--swiggy-tint-mid)] bg-gradient-to-br from-[var(--swiggy-salt)] to-white p-5 [box-shadow:var(--sg-shadow-card)]">
        <div aria-hidden="true" className="absolute -right-14 -top-16 -z-10 h-48 w-48 rounded-full bg-[#FF5200]/15 blur-3xl" />
        <p className="text-xs font-extrabold uppercase tracking-widest text-[var(--swiggy-orange-ink)]">Swiggy One × PocketLoop</p>
        <h1 className="sg-heading mt-1 text-2xl">Student Rewards</h1>
        <p className="mt-1 text-sm text-[var(--text-muted)]">Four quick steps. Both consents start OFF and you choose each one separately.</p>
        {!loading && !me && (
          <div className="mt-4 space-y-2">
            <a href={`${API_URL}/auth/start`} className={`${btn} sg-sheen w-full bg-[var(--swiggy-orange-ink)] text-center text-white hover:bg-[#FF6A00]`}>Continue with Swiggy</a>
            {isMock && (
              <>
                <a href={`${API_URL}/auth/start?as=student_1`} className={`${btn} w-full flex-wrap gap-2 border border-[var(--swiggy-orange)] bg-white text-center text-[var(--swiggy-orange-ink)] hover:bg-[var(--swiggy-salt)]`}>Continue as Student 1 (Demo) <SimulatedBadge label="Mock login" /></a>
                <p className="flex flex-wrap items-center justify-center text-center text-xs text-[var(--text-muted)]">More demo students: {MOCK_STUDENTS.slice(1).map((st, i) => <a key={st} href={`${API_URL}/auth/start?as=${st}`} className="inline-flex min-h-[44px] items-center px-2 font-bold text-[var(--swiggy-orange-ink)] underline">Student {i + 2}</a>)}</p>
              </>
            )}
          </div>
        )}
        {me && <p className="sg-pill-pop mt-3 inline-flex min-h-[32px] items-center gap-1 rounded-full bg-[var(--sg-green-tint)] px-3 text-xs font-bold text-[var(--veg-green-ink)]">✓ Signed in with Swiggy</p>}
      </div>

      {(coverage || couponPreviews.length > 0) && <section aria-label="Public campus coverage" className="space-y-2 px-1">
        {coverage && <p className="text-xs leading-relaxed text-[var(--text-primary)]"><strong>Campus coverage · </strong>{coverage.restaurants} restaurants · {coverage.cafesBakeries} cafes/bakeries · {coverage.dineoutVenues} dineout venues · {coverage.studentBudgetCombos} budget combos</p>}
        {couponPreviews.length > 0 && <div className="flex flex-wrap gap-2" aria-label="Catalog coupon previews">
          {couponPreviews.map((coupon, index) => <span key={`${coupon.title}:${index}`} className="max-w-full rounded-full bg-[var(--swiggy-salt)] px-2.5 py-1 text-xs font-bold text-[var(--swiggy-orange-ink)]">{coupon.title}</span>)}
        </div>}
      </section>}

      <Step n={1} title="Swiggy account" done={signedIn}>
        {loading ? <div className="sg-shimmer h-10 rounded-xl" role="status" aria-label="Checking your session" /> : me ? (
          <div className="flex items-center justify-between gap-2">
            <p className="min-w-0 break-all text-sm text-[var(--veg-green-ink)]">Connected as <code className="rounded bg-[var(--bg-surface-subtle)] px-1">{me.id}</code></p>
            <button type="button" onClick={() => void logout()} className="sg-press inline-flex min-h-[44px] shrink-0 items-center px-2 text-xs font-bold text-[var(--text-muted)] underline">Sign out</button>
          </div>
        ) : (
          <p className="text-sm text-[var(--text-muted)]">Sign in with the buttons above to begin.</p>
        )}
      </Step>

      <Step n={2} title="Student Rewards verification" done={!!me?.verified} badge={<SimulatedBadge />}>
        {me?.verified ? (
          <div className="sg-anim-pop flex items-center gap-3 rounded-xl border border-[#0F7A55]/20 bg-[var(--sg-green-tint)] p-3"><span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--veg-green-ink)] font-bold text-white">✓</span><div className="min-w-0"><p className="text-sm font-extrabold text-[var(--veg-green-ink)]">Verified campus student</p><p className="text-xs text-[var(--text-muted)]">Student Rewards active (simulated).</p></div></div>
        ) : (
          <div className="space-y-2">
            <label className="block text-xs font-bold text-[var(--text-heading)]" htmlFor="sid">Campus email or roll number</label>
            <input id="sid" className={input} placeholder="cs24b012@smail.iitm.ac.in or CS24B012" value={studentId} onChange={(e) => setStudentId(e.target.value)} disabled={!signedIn} autoComplete="off" />
            <div className="flex gap-2">
              <button type="button" onClick={() => verify(false)} disabled={!signedIn || busy !== null} className={`${btn} flex-1 border border-[var(--swiggy-orange)] bg-white text-[var(--swiggy-orange-ink)] hover:bg-[var(--swiggy-salt)]`}>Verify</button>
              <button type="button" onClick={() => verify(true)} disabled={!signedIn || busy !== null} className={`${btn} flex-1 bg-[var(--text-heading)] text-white hover:bg-[#1B0D0B]`}>One-tap mock verify</button>
            </div>
            <p className="text-xs text-[var(--text-muted)]">Fill in step 3 first. Nothing is sent to a real verification service.</p>
          </div>
        )}
      </Step>

      <Step n={3} title="Hostel block & gate" done={!!me?.hostelBlock && !!me?.gate}>
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-bold text-[var(--text-heading)]" htmlFor="hostel">Hostel block</label>
            <input id="hostel" className={input} placeholder="Cauvery Hostel" maxLength={40} value={hostel} onChange={(e) => setHostel(e.target.value)} disabled={!signedIn} />
          </div>
          <fieldset disabled={!signedIn}>
            <legend className="mb-1.5 text-xs font-bold text-[var(--text-heading)]">Campus gate</legend>
            <div className="grid grid-cols-2 gap-2">
              {GATES.map((g) => {
                const on = gate === g;
                return (
                  <label key={g} className={`sg-press relative flex min-h-[56px] min-w-0 cursor-pointer items-center gap-2 rounded-xl border-2 p-2.5 text-left text-sm font-bold transition-[border-color,background-color,box-shadow] duration-200 focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--swiggy-orange)] ${on ? 'sg-pill-pop border-[var(--swiggy-orange-ink)] bg-[var(--swiggy-salt)] text-[var(--swiggy-orange-ink)] [box-shadow:var(--sg-ring-orange)]' : 'border-[var(--border-default)] bg-white text-[var(--text-primary)] hover:border-[var(--swiggy-tint-mid)]'} ${signedIn ? '' : 'opacity-50'}`}>
                    <input type="radio" name="gate" value={g} checked={on} onChange={() => setGate(g)} className="sr-only" />
                    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0"><path fill="currentColor" fillRule="evenodd" d="M12 2a7 7 0 00-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 00-7-7zm0 9.5A2.5 2.5 0 1112 6.5a2.5 2.5 0 010 5z" /></svg>
                    <span className="min-w-0 flex-1 leading-tight">{g}</span>
                    {on && <span aria-hidden="true" className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--swiggy-orange-ink)] text-[11px] text-white">✓</span>}
                  </label>
                );
              })}
            </div>
          </fieldset>
        </div>
      </Step>

      <Step n={4} title="Your choices" done={!!me && (me.poolConsent || me.crewConsent)}>
        <div className="space-y-2.5">
          <Toggle label="Hostel pool matching" desc="Required to join pools. Lets us match you with others at your gate and share your hostel block and gate with them." on={pool} onChange={setPool} />
          <Toggle label="Drop Crew & weekend Dineout" desc="Required to join crews or redeem coins. Crew members see your handle and pledged coins, never your orders." on={crew} onChange={setCrew} />
        </div>
        <SwiggyButton size="touch" type="button" onClick={save} disabled={!signedIn || busy !== null} className="mt-4 min-h-[48px] w-full rounded-xl">{busy === 'save' ? 'Saving…' : 'Save profile'}</SwiggyButton>
      </Step>

      {msg && <p role={msg.kind === 'err' ? 'alert' : 'status'} className={`sg-anim-pop rounded-xl border p-3 text-sm ${msg.kind === 'err' ? 'border-red-200 bg-red-50 text-red-800' : 'border-[#0F7A55]/25 bg-[var(--sg-green-tint)] text-[var(--veg-green-ink)]'}`}>{msg.text}</p>}

      {ready && (
        <Link href="/ask" className={`${btn} sg-sheen min-h-[48px] w-full bg-[var(--swiggy-orange-ink)] text-center text-white hover:bg-[#FF6A00]`}>You’re all set. Go to Ask →</Link>
      )}
      {signedIn && !ready && me && (
        <p className="text-xs text-[var(--text-muted)]">To use pools you need a verified account and pool matching switched on.</p>
      )}

      {signedIn && (
        <section aria-label="Account reset" className="pt-2 text-center">
          {!confirmDelete ? (
            <button type="button" onClick={() => setConfirmDelete(true)} className="sg-press inline-flex min-h-[44px] items-center px-3 text-xs text-[var(--text-muted)] underline">Reset or delete my account</button>
          ) : (
            <div className="sg-anim-pop space-y-2 rounded-2xl border border-red-200 bg-red-50 p-4 text-left">
              <p className="text-xs text-red-900">This deletes your profile, tokens, pool memberships, coins and budgets. It cannot be undone.</p>
              <div className="flex gap-2">
                <button type="button" onClick={() => void deleteAccount()} disabled={busy !== null} className={`${btn} flex-1 bg-red-600 text-white`}>{busy === 'delete' ? 'Erasing…' : 'Yes, erase everything'}</button>
                <button type="button" onClick={() => setConfirmDelete(false)} className={`${btn} flex-1 border border-[var(--border-default)] bg-white text-[var(--text-heading)] hover:bg-[var(--bg-surface-subtle)]`}>Keep my account</button>
              </div>
            </div>
          )}
        </section>
      )}
    </section>
  );
}
