'use client';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function Picture({ name }: { name: string }) {
  const ref = useRef<HTMLImageElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');

  // The image can finish before React attaches its handlers.
  useEffect(() => {
    const img = ref.current;
    if (img?.complete) setStatus(img.naturalWidth ? 'ready' : 'failed');
  }, []);

  if (status === 'failed') {
    return (
      <span role="img" aria-label={name} className="absolute inset-0 grid place-items-center bg-gradient-to-br from-peach-200 to-[#FFE9B8] text-accent">
        <Icon name="bowl" className="h-2/5 w-2/5" />
      </span>
    );
  }
  return (
    <>
      {status === 'loading' && <span aria-hidden="true" className="animate-shimmer absolute inset-0" />}
      <img ref={ref} src={`/food/${slug(name)}.jpg`} alt={name} loading="lazy" onLoad={() => setStatus('ready')} onError={() => setStatus('failed')}
        className={`absolute inset-0 h-full w-full object-cover ${status === 'ready' ? '' : 'opacity-0'}`} />
    </>
  );
}

export function Photo({ name, className = '' }: { name: string; className?: string }) {
  return (
    <div className={`relative overflow-hidden bg-peach-100 ${className}`}>
      <Picture key={name} name={name} />
    </div>
  );
}