'use client';
import { useEffect, useState } from 'react';
import { FulfilmentBadge } from '@/components/FulfilmentBadge';
import { fetchStockAlerts, shopErrorMessage, type StockAlertsResponse } from '@/lib/shop-api';

export function StockAlerts({ podId }: { podId: string }) {
  const [data, setData] = useState<StockAlertsResponse | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    const load = () => fetchStockAlerts(podId).then(
      (r) => { if (live) { setData(r); setError(''); } },
      (e) => { if (live) setError(shopErrorMessage(e)); },
    );
    void load();
    const timer = setInterval(load, 15_000);
    return () => { live = false; clearInterval(timer); };
  }, [podId]);
  const alerts = data?.pods.find((p) => p.pod_id === podId)?.alerts;
  return (
    <section aria-label="Stock alerts" className="mb-3 rounded-xl border border-[#F8AE88] p-3 text-xs">
      <h2 className="text-sm font-extrabold">Stock alerts{alerts ? ` (${alerts.length})` : ''}</h2>
      <FulfilmentBadge fulfilment={data?.fulfilment} />
      {error && <p role="alert" className="mt-2">{error}</p>}
      {!data && !error && <p className="mt-2">Checking stock…</p>}
      {alerts?.length === 0 && <p className="mt-2">No items are low or out of stock.</p>}
      <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto">
        {alerts?.map((a) => (
          <li key={a.sku_id} className="flex justify-between gap-2">
            <span className="min-w-0 truncate"><b className={a.level === 'OUT' ? 'text-[#C62828]' : 'text-[#B43C00]'}>{a.level}</b> {a.name} ({a.on_hand} left)</span>
            <span className="shrink-0">Receive {a.suggested_receive_qty}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
