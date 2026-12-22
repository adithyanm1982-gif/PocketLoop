type Provider = 'swiggy' | 'dineout';

const COPY: Record<Provider, { text: string; box: string; mark: string }> = {
  swiggy: { text: 'Powered by Swiggy', box: 'border-[#E9E9EB] bg-[#FFF3ED] text-swiggy-orange-dark', mark: '#FF5200' },
  dineout: { text: 'Powered by Dineout', box: 'border-[#E9E9EB] bg-[#E8F7F0] text-[#0F7A55]', mark: '#0F7A55' },
};

/** Required attribution next to search results, carts and booking confirmations. */
export function AttributionBadge({ provider, className = '' }: { provider: Provider; className?: string }) {
  const c = COPY[provider];
  return (
    <span className={`sg-root inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold tracking-tight [box-shadow:0_1px_2px_rgba(40,44,63,0.06)] ${c.box} ${className}`}>
      {provider === 'swiggy' ? (
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <rect width="16" height="16" rx="4" fill={c.mark} />
          <path d="M8 3.2c-2 0-3.3 1.1-3.3 2.6 0 2.7 4.3 1.8 4.3 3.4 0 .6-.5 1-1.2 1-.8 0-1.4-.4-1.6-1.1l-1.5.5c.4 1.3 1.6 2.1 3.1 2.1 1.8 0 3-1 3-2.5 0-2.8-4.3-1.9-4.3-3.4 0-.5.4-.8 1-.8.6 0 1.1.3 1.3.9l1.4-.5C10.7 3.9 9.6 3.2 8 3.2z" fill="#fff" />
        </svg>
      ) : (
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <rect width="16" height="16" rx="8" fill={c.mark} />
          <path d="M5 3v3.2c0 .9.6 1.5 1.5 1.5V13M8 3v4.7M11 13V3c-1.1.6-1.7 1.9-1.7 3.5 0 .8.5 1.2 1.7 1.2" fill="none" stroke="#fff" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
      {c.text}
    </span>
  );
}
