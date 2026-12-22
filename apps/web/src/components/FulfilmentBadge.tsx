export interface Fulfilment { current: string; proposed: string; live: boolean }

export function FulfilmentBadge({ fulfilment }: { fulfilment?: Fulfilment }) {
  if (!fulfilment) return null;
  const chip = 'rounded-full px-2.5 py-1 text-[11px] font-bold';
  return (
    <p className="mt-2 flex flex-wrap gap-1.5">
      {fulfilment.current === 'SIMULATED_PARTNER_SHOP' && <span className={`${chip} bg-[#FFEDE3]`}>Simulated partner shop</span>}
      {fulfilment.proposed === 'SWIGGY_MICRO_DARK_STORE' && !fulfilment.live && <span className={`${chip} border border-dashed border-[#F58B55]`}>Proposed micro-dark-store · not live</span>}
    </p>
  );
}
