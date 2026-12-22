import { HomeFeed } from '@/components/food/HomeFeed';
import { getCombos, getVenues } from '@/lib/datasets';

export default function HomePage() {
  return <HomeFeed venues={getVenues()} combos={getCombos()} />;
}