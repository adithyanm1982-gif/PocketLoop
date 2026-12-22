'use client';
import { useEffect, useState } from 'react';

/** SSR-safe: renders as online until mounted. The live region stays mounted (empty when online) so changes are announced. */
export function OfflineBanner({ className = '' }: { className?: string }) {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    sync();
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => { window.removeEventListener('online', sync); window.removeEventListener('offline', sync); };
  }, []);
  return (
    <div role="status" aria-live="polite" className={className}>
      {!online && (
        <p className="sg-root mt-2 rounded-lg border border-[var(--warning)] bg-[#FFF1CC] px-3 py-2 text-xs font-semibold text-[var(--text-primary)]">
          You are offline. Live actions like joining a pool or placing an order need a connection.
        </p>
      )}
    </div>
  );
}
