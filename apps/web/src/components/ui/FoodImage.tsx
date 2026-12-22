'use client';
import { useState } from 'react';

/** Full-width food photo with a gradient fallback. Children sit on top as badges. */
export function FoodImage({ src, alt, className = 'h-36', children }: { src: string; alt: string; className?: string; children?: React.ReactNode }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className={`relative w-full overflow-hidden ${className}`} style={{ background: 'var(--accent-grad)' }}>
      {!failed && src && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} className="absolute inset-0 h-full w-full object-cover" />
      )}
      <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-transparent" />
      {children}
    </div>
  );
}