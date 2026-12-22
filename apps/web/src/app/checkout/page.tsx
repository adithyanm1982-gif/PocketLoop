import { CheckoutView } from '@/components/cart/CheckoutView';
import { getFees } from '@/lib/datasets';

export default function CheckoutPage() {
  return <CheckoutView fees={getFees()} />;
}