import { formatInr } from '@/lib/api';
import type { BudgetDto } from '@/lib/types';

/** Food vs Essentials split. Renders nothing extra when an older API omits the fields. */
export function BudgetSplit({ budget }: { budget: BudgetDto }) {
  const food = budget.byCategory?.food ?? budget.foodSpentPaise;
  const essentials = budget.byCategory?.essentials ?? budget.essentialsSpentPaise;
  return (
    <>
      {food !== undefined && essentials !== undefined && (
        <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
          {([['Food', food], ['Essentials', essentials]] as const).map(([label, paise]) => (
            <div key={label} className="rounded-xl bg-[#FFEDE3] px-3 py-2"><dt>{label}</dt><dd className="text-sm font-bold tabular-nums">{formatInr(paise)}</dd></div>
          ))}
        </dl>
      )}
      {budget.overBudget && <p role="alert" className="mt-2 rounded-xl border border-[#FF5200] px-3 py-2 text-xs font-bold">Over budget by {formatInr(budget.spentPaise - budget.amountPaise)} this week.</p>}
    </>
  );
}
