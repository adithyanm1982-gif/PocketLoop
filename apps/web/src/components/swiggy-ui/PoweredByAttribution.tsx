type Brand = 'swiggy' | 'instamart' | 'dineout';
const BRAND: Record<Brand, { text: string; dot: string; bg: string }> = {
  swiggy: { text: 'Powered by Swiggy', dot: 'var(--swiggy-orange)', bg: 'var(--swiggy-salt)' },
  instamart: { text: 'Powered by Instamart', dot: 'var(--instamart-blue)', bg: 'var(--instamart-blue-tint)' },
  dineout: { text: 'Powered by Dineout', dot: 'var(--dineout-deep)', bg: '#E8FBF5' },
};

/** Attribution strip only; it does not claim Swiggy endorsement or partnership. */
export function PoweredByAttribution({ brand = 'swiggy', className = '' }: { brand?: Brand; className?: string }) {
  const b = BRAND[brand];
  return (
    <span className={`sg-root inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold text-[var(--text-heading)] ${className}`} style={{ background: b.bg }}>
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full" style={{ background: b.dot }} />
      {b.text}
    </span>
  );
}
