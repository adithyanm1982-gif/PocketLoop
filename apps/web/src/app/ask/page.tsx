import { AskClient } from '@/components/food/AskClient';
import { getCombos, getCoupons, getFees, getVenues } from '@/lib/datasets';

export default async function AskPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q = '' } = await searchParams;
  return <AskClient key={q} initial={q} venues={getVenues()} combos={getCombos()} coupons={getCoupons()} fees={getFees()} />;
}