import { z } from 'zod';
import { PaiseSchema, weekStart, weekStartIST } from '@pocketloop/shared';
import type { Queryable } from '../db/client';

const DAY = 86_400_000;
const IST_MS = 330 * 60_000;

/** Real calendar dates only: Date.parse alone accepts 2026-02-31 and silently rolls it into March. */
const isRealDate = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
export const WeekStartSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isRealDate, 'Invalid date');
export const MAX_BUDGET_PAISE = 100_000_000; // Rs 10 lakh/week: keeps values inside INTEGER on every driver
export const PutBudgetSchema = z.object({ amountPaise: PaiseSchema.max(MAX_BUDGET_PAISE), weekStart: WeekStartSchema.optional() });
export const GetBudgetQuerySchema = z.object({ weekStart: WeekStartSchema.optional() });

/** Normalise any date to its Monday (UTC calendar of the given YYYY-MM-DD). */
/** `now` drives the default (current IST) week, so an injected clock and the derived week can never disagree. */
export const normaliseWeek = (ws?: string, now: Date = new Date()) => (ws ? weekStart(new Date(`${ws}T00:00:00Z`)) : weekStartIST(now));

export async function putBudget(db: Queryable, userId: string, amountPaise: number, ws?: string) {
  const week = normaliseWeek(ws);
  await db.run(
    `INSERT INTO budgets (user_id, week_start, amount_paise) VALUES (?, ?, ?)
     ON CONFLICT (user_id, week_start) DO UPDATE SET amount_paise = excluded.amount_paise`,
    [userId, week, amountPaise],
  );
  return week;
}

/** Pod order states that count as spent: paid and not cancelled. QUOTED is an unpaid quote; CANCELLED is restocked and free. */
export const POD_SPENT_STATES = ['PAID', 'PICKING', 'PACKED', 'HANDED_TO_RIDER', 'DELIVERED'] as const;

/**
 * Spent/remaining are always derived from orders; never stored.
 * Phase 19 (P0_1): ONE authoritative weekly budget = Food (`orders`, minus CANCELLED/REFUNDED) + Essentials Pod (`pod_orders`, paid and not cancelled).
 * The two tables never share a row (pod orders are not mirrored into `orders`), so nothing is double-counted.
 * `spentPaise`/`remainingPaise` keep their old meaning (now the combined total); the category split is additive.
 */
export async function computeBudget(db: Queryable, userId: string, ws?: string, now: Date = new Date()) {
  const week = normaliseWeek(ws, now);
  const startMs = Date.parse(`${week}T00:00:00+05:30`); // IST midnight Monday
  const startIso = new Date(startMs).toISOString();
  const endIso = new Date(startMs + 7 * DAY).toISOString();

  const b = await db.query<{ amount_paise: number | string }>('SELECT amount_paise FROM budgets WHERE user_id = ? AND week_start = ?', [userId, week]);
  const amountPaise = b[0] ? Number(b[0].amount_paise) : 0;

  const s = await db.query<{ spent: number | string | null }>(
    `SELECT COALESCE(SUM(total_paise), 0) AS spent FROM orders
     WHERE user_id = ? AND created_at >= ? AND created_at < ? AND state NOT IN ('CANCELLED', 'REFUNDED')`,
    [userId, startIso, endIso],
  );
  const foodSpentPaise = Number(s[0]?.spent ?? 0);
  const podStates = POD_SPENT_STATES.map(() => '?').join(', ');
  const p = await db.query<{ spent: number | string | null }>(
    `SELECT COALESCE(SUM(total_paise), 0) AS spent FROM pod_orders
     WHERE user_id = ? AND created_at >= ? AND created_at < ? AND state IN (${podStates}) AND refunded_at IS NULL`,
    [userId, startIso, endIso, ...POD_SPENT_STATES],
  );
  const essentialsSpentPaise = Number(p[0]?.spent ?? 0);
  const spentPaise = foodSpentPaise + essentialsSpentPaise;
  const remainingPaise = Math.max(0, amountPaise - spentPaise);

  // Dinners left in the week, counting today (IST): 7 before the week, 1 after it ends.
  const elapsedDays = Math.floor((now.getTime() + IST_MS - (startMs + IST_MS)) / DAY);
  const dinnersLeft = Math.min(7, Math.max(1, 7 - Math.max(0, elapsedDays)));
  const suggestedMealCapPaise = Math.max(1, Math.floor(remainingPaise / dinnersLeft));

  return {
    weekStart: week, amountPaise, spentPaise, remainingPaise, suggestedMealCapPaise, hasBudget: b.length > 0,
    // Additive (Phase 19): category breakdown. foodSpentPaise + essentialsSpentPaise === spentPaise.
    foodSpentPaise, essentialsSpentPaise,
    byCategory: { food: foodSpentPaise, essentials: essentialsSpentPaise },
    overBudget: amountPaise > 0 && spentPaise > amountPaise,
  };
}

/** Phase 4 entry point: derived weekly budget for a user (defaults to the current IST week). */
export const getDerivedBudget = (db: Queryable, userId: string, ws?: string, now?: Date) => computeBudget(db, userId, ws, now);
