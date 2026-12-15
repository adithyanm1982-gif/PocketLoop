const IST_OFFSET_MIN = 330; // UTC+5:30
const MS_PER_MIN = 60_000;
const MS_PER_DAY = 86_400_000;

/** Current time as UTC ISO-8601 string (or the given Date/epoch ms). */
export function nowIso(d: Date | number = new Date()): string {
  return new Date(d).toISOString();
}

/** Add minutes to a UTC ISO string, returning a UTC ISO string. */
export function addMinutesIso(iso: string, minutes: number): string {
  return new Date(new Date(iso).getTime() + minutes * MS_PER_MIN).toISOString();
}

/** Display a UTC instant in IST, e.g. "14 Dec 2026, 3:30 pm IST". */
export function formatIST(input: string | Date): string {
  const d = typeof input === 'string' ? new Date(input) : input;
  const s = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(d);
  return `${s} IST`;
}

/**
 * Monday-start week as a UTC date string (YYYY-MM-DD) for the given instant.
 * Uses the UTC calendar date of the instant.
 */
export function weekStart(input: string | Date = new Date()): string {
  const d = typeof input === 'string' ? new Date(input) : input;
  const day = d.getUTCDay(); // 0=Sun..6=Sat
  const sinceMonday = (day + 6) % 7;
  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - sinceMonday * MS_PER_DAY);
  return monday.toISOString().slice(0, 10);
}

/** Week start based on the IST calendar date (week boundary at IST midnight), as YYYY-MM-DD. */
export function weekStartIST(input: string | Date = new Date()): string {
  const d = typeof input === 'string' ? new Date(input) : input;
  return weekStart(new Date(d.getTime() + IST_OFFSET_MIN * MS_PER_MIN));
}

/** Format integer paise as rupees, e.g. 100000 -> "₹1,000", 12550 -> "₹125.50". */
export function formatRupees(paise: number): string {
  if (!Number.isInteger(paise)) throw new Error('paise must be an integer');
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  const whole = new Intl.NumberFormat('en-IN').format(rupees);
  return `${neg ? '-' : ''}₹${whole}${rem ? '.' + String(rem).padStart(2, '0') : ''}`;
}
