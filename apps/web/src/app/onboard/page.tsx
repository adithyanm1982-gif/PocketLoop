'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { API_URL, ApiClientError, apiFetch, errorMessage } from '@/lib/api';
import type { MeDto, ToolsStatus } from '@/lib/types';
import { SimulatedBadge } from '@/components/SimulatedBadge';
import { useMe } from '@/components/MeProvider';

const GATES = ['Main Gate', 'North Hostel Gate', 'South Hostel Gate', 'Library Gate'] as const;
const EDU = /^[^\s@]+@[^\s@]+\.(edu|ac\.in)$/i;
const ROLL = /^[A-Z]{2,4}\d{2}[A-Z]?\d{2,5}$/i;
const MOCK_STUDENTS = ['student_1', 'student_2', 'student_3'] as const;

function Step({ n, title, done, badge, children }: { n: number; title: string; done?: boolean; badge?: ReactNode; children: ReactNode }) {
  return (
    <section className="animate-fade-slide rounded-2xl bg-white p-4 shadow-sw-card">
      <header className="mb-3 flex items-center gap-2">
        <span className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold ${done ? 'bg-swiggy-green text-white' : 'bg-stone-200 text-swiggy-muted'}`}>{done ? '✓' : n}</span>
        <h2 className="text-sm font-bold text-swiggy-ink">{title}</h2>
        {badge}
      </header>
      {children}
    </section>
  );
}

function Toggle({ label, desc, on, onChange }: { label: string; desc: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start gap-3 rounded-2xl border border-stone-200 bg-white p-3 shadow-sw-card">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{label}</p>
        <p className="mt-0.5 text-xs text-swiggy-muted">{desc}</p>
      </div>
      <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
        className={`sw-tap relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors ${on ? 'bg-swiggy-green' : 'bg-stone-300'}`}>
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? 'left-[22px]' : 'left-0.5'}`} />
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
  const input = 'w-full rounded-xl border border-stone-200 bg-white px-3 py-2 text-sm text-swiggy-ink placeholder:text-stone-400';
  const btn = 'sw-tap rounded-xl px-3 py-2.5 text-sm font-bold disabled:opacity-50';

  return (
    <section className="space-y-4 pt-5 pb-4">
      <div className="animate-fade-slide rounded-2xl bg-gradient-to-br from-[#FC8019] to-[#E26D0E] p-5 text-white shadow-sw-float">
        <p className="text-xs font-bold uppercase tracking-widest text-white/90">Swiggy One × PocketLoop</p>
        <h1 className="text-2xl font-bold">Student Rewards</h1>
        <p className="mt-1 text-sm text-white/90">Four quick steps. Both consents start OFF and you choose each one separately.</p>
        {!loading && !me && (
          <div className="mt-4 space-y-2">
            <a href={`${API_URL}/auth/start`} className={`${btn} block bg-white text-center text-swiggy-orange-dark`}>Continue with Swiggy</a>
            {isMock && (
              <>
                <a href={`${API_URL}/auth/start?as=student_1`} className={`${btn} flex items-center justify-center gap-2 border border-white/60 text-center text-white`}>Continue as Student 1 (Demo) <SimulatedBadge label="Mock login" /></a>
                <p className="text-center text-xs text-white/80">More demo students: {MOCK_STUDENTS.slice(1).map((st, i) => <a key={st} href={`${API_URL}/auth/start?as=${st}`} className="mx-1 underline">Student {i + 2}</a>)}</p>
              </>
            )}
          </div>
        )}
        {me && <p className="mt-3 inline-flex items-center gap-1 rounded-full bg-white/20 px-3 py-1 text-xs font-bold">✓ Signed in with Swiggy</p>}
      </div>

      <Step n={1} title="Swiggy account" done={signedIn}>
        {loading ? <p className="text-sm text-stone-500">Checking your session…</p> : me ? (
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm text-emerald-700">Connected as <code className="rounded bg-stone-100 px-1">{me.id}</code></p>
            <button type="button" onClick={() => void logout()} className="text-xs font-medium text-stone-500 underline">Sign out</button>
          </div>
        ) : (
          <p className="text-sm text-swiggy-muted">Sign in with the buttons above to begin.</p>
        )}
      </Step>

      <Step n={2} title="Student Rewards verification" done={!!me?.verified} badge={<SimulatedBadge />}>
        {me?.verified ? (
          <div className="animate-pop-in flex items-center gap-3 rounded-xl bg-swiggy-green-soft p-3"><span className="flex h-9 w-9 items-center justify-center rounded-full bg-swiggy-green font-bold text-white">✓</span><div><p className="text-sm font-bold text-swiggy-green">Verified campus student</p><p className="text-xs text-swiggy-muted">Student Rewards active (simulated).</p></div></div>
        ) : (
          <div className="space-y-2">
            <label className="block text-xs font-medium text-stone-600" htmlFor="sid">Campus email or roll number</label>
            <input id="sid" className={input} placeholder="cs24b012@smail.iitm.ac.in or CS24B012" value={studentId} onChange={(e) => setStudentId(e.target.value)} disabled={!signedIn} autoComplete="off" />
            <div className="flex gap-2">
              <button type="button" onClick={() => verify(false)} disabled={!signedIn || busy !== null} className={`${btn} flex-1 border border-swiggy-orange text-swiggy-orange`}>Verify</button>
              <button type="button" onClick={() => verify(true)} disabled={!signedIn || busy !== null} className={`${btn} flex-1 bg-swiggy-ink text-white`}>One-tap mock verify</button>
            </div>
            <p className="text-xs text-swiggy-muted">Fill in step 3 first. Nothing is sent to a real verification service.</p>
          </div>
        )}
      </Step>

      <Step n={3} title="Hostel block & gate" done={!!me?.hostelBlock && !!me?.gate}>
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-stone-600" htmlFor="hostel">Hostel block</label>
            <input id="hostel" className={input} placeholder="Cauvery Hostel" maxLength={40} value={hostel} onChange={(e) => setHostel(e.target.value)} disabled={!signedIn} />
          </div>
          <fieldset disabled={!signedIn}>
            <legend className="mb-1 text-xs font-medium text-stone-600">Campus gate</legend>
            <div className="grid grid-cols-2 gap-2">
              {GATES.map((g) => (
                <label key={g} className={`sw-tap cursor-pointer rounded-full border px-3 py-2 text-center text-sm font-semibold ${gate === g ? 'border-swiggy-orange bg-swiggy-orange text-white' : 'border-stone-200 bg-white text-swiggy-ink'}`}>
                  <input type="radio" name="gate" value={g} checked={gate === g} onChange={() => setGate(g)} className="sr-only" />
                  {g}
                </label>
              ))}
            </div>
          </fieldset>
        </div>
      </Step>

      <Step n={4} title="Your choices" done={!!me && (me.poolConsent || me.crewConsent)}>
        <div className="space-y-2.5">
          <Toggle label="Hostel pool matching" desc="Required to join pools. Lets us match you with others at your gate and share your hostel block and gate with them." on={pool} onChange={setPool} />
          <Toggle label="Drop Crew & weekend Dineout" desc="Required to join crews or redeem coins. Crew members see your handle and pledged coins, never your orders." on={crew} onChange={setCrew} />
        </div>
        <button type="button" onClick={save} disabled={!signedIn || busy !== null} className={`${btn} mt-4 w-full bg-swiggy-orange text-white`}>{busy === 'save' ? 'Saving…' : 'Save profile'}</button>
      </Step>

      {msg && <p role={msg.kind === 'err' ? 'alert' : 'status'} className={`rounded-lg border p-3 text-sm ${msg.kind === 'err' ? 'border-red-200 bg-red-50 text-red-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>{msg.text}</p>}

      {ready && (
        <Link href="/ask" className={`${btn} block bg-swiggy-ink text-center text-white`}>You’re all set. Go to Ask →</Link>
      )}
      {signedIn && !ready && me && (
        <p className="text-xs text-stone-500">To use pools you need a verified account and pool matching switched on.</p>
      )}

      {signedIn && (
        <section aria-label="Account reset" className="pt-2 text-center">
          {!confirmDelete ? (
            <button type="button" onClick={() => setConfirmDelete(true)} className="text-xs text-swiggy-muted underline">Reset or delete my account</button>
          ) : (
            <div className="animate-pop-in space-y-2 rounded-2xl border border-red-200 bg-red-50 p-4 text-left">
              <p className="text-xs text-red-900">This deletes your profile, tokens, pool memberships, coins and budgets. It cannot be undone.</p>
              <div className="flex gap-2">
                <button type="button" onClick={() => void deleteAccount()} disabled={busy !== null} className={`${btn} flex-1 bg-red-600 text-white`}>{busy === 'delete' ? 'Erasing…' : 'Yes, erase everything'}</button>
                <button type="button" onClick={() => setConfirmDelete(false)} className={`${btn} flex-1 border border-stone-300 bg-white`}>Keep my account</button>
              </div>
            </div>
          )}
        </section>
      )}
    </section>
  );
}
