/** Marks every simulated feature (mock verification, simulated discounts, coins, simulator controls). */
export function SimulatedBadge({ label = 'Simulated', className = '' }: { label?: string; className?: string }) {
  return (
    <span
      title="This is a simulation for the demo. No real money moves."
      className={`inline-flex items-center gap-1 rounded-full border border-[#FC8019]/25 bg-[#FFF3E8] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#E26D0E] ${className}`}
    >
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M5 1l4 7.5H1z" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" /><circle cx="5" cy="6.6" r=".6" fill="currentColor" /></svg>
      {label}
    </span>
  );
}
