import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Icon } from '@/components/Icon';
import { Photo } from '@/components/food/Photo';
import { getVenues } from '@/lib/datasets';

const anchor = (s: string) => `cat-${s.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

export default async function MenuPage({ params }: { params: Promise<{ venueId: string }> }) {
  const { venueId } = await params;
  const v = getVenues().find((x) => x.venueId === venueId);
  if (!v) notFound();
  const categories = [...new Set(v.menu.map((m) => m.category))];

  return (
    <div className="mx-auto max-w-3xl py-4">
      <Link href="/" className="inline-flex min-h-[44px] items-center gap-1 text-sm font-extrabold text-accent transition-all hover:gap-3">
        <Icon name="back" />All places
      </Link>

      <header className="pl-card mt-2">
        <div className="pl-awning" aria-hidden="true" />
        <div className="flex items-center gap-4 p-5">
          <div className="min-w-0 flex-1">
            <h1 className="text-3xl font-extrabold leading-tight">{v.name}</h1>
            <p className="mt-1 text-sm font-semibold text-cocoa-soft">{v.cuisines.join(', ')}</p>
            <p className="text-sm font-semibold text-cocoa-soft">{v.area}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <span className="sw-pill"><Icon name="star" filled className="h-3 w-3 text-peach-500" />{v.rating} ({v.ratingCount})</span>
              <span className="sw-pill"><Icon name="clock" className="h-3 w-3" />{v.estDeliveryTimeMins} mins</span>
            </div>
          </div>
          <Photo name={v.menu[0]?.name ?? v.name} className="pl-float hidden h-32 w-32 shrink-0 rounded-full border-4 border-white shadow-sw-float sm:block" />
        </div>
      </header>

      <nav aria-label="Menu categories" className="no-scrollbar sticky top-0 z-section-header -mx-4 mt-3 flex gap-2 overflow-x-auto bg-peach-50/90 px-4 py-3 backdrop-blur">
        {categories.map((c) => <a key={c} href={`#${anchor(c)}`} className="pl-chip">{c}</a>)}
      </nav>

      {categories.map((category) => (
        <section key={category} id={anchor(category)} className="scroll-mt-20">
          <h2 className="mb-3 mt-6 text-2xl font-extrabold">{category}</h2>
          {v.menu.filter((m) => m.category === category).map((m) => (
            <article key={m.itemId} className="pl-card pl-zoom mb-4 flex gap-4 p-3 transition hover:-translate-y-1 hover:shadow-sw-float">
              <div className="min-w-0 flex-1 py-1">
                <p className={`text-xs font-extrabold ${m.isVeg ? 'text-[var(--veg-green)]' : 'text-[var(--nonveg-red)]'}`}>{m.isVeg ? '● Veg' : '▲ Non-veg'}</p>
                <h3 className="text-base font-extrabold leading-tight">{m.name}</h3>
                <p className="font-display text-xl font-extrabold">₹{m.priceINR}</p>
                <p className="mt-1 text-xs font-medium text-cocoa-soft">{m.description}</p>
              </div>
              <div className="w-32 shrink-0 text-center">
                <Photo name={m.name} className="h-28 rounded-[22px]" />
                {m.inStock
                  ? <Link href={`/ask?q=${encodeURIComponent(m.name)}`} aria-label={`Order ${m.name}`} className="sw-btn -mt-5 !min-h-[44px]">Order</Link>
                  : <span className="mt-2 block text-xs font-bold text-cocoa-soft">Sold out</span>}
              </div>
            </article>
          ))}
        </section>
      ))}
    </div>
  );
}