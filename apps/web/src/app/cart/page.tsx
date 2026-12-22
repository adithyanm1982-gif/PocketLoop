import { CartView } from '@/components/cart/CartView';
import { getFees } from '@/lib/datasets';

export default function CartPage() {
  return <CartView fees={getFees()} />;
}
