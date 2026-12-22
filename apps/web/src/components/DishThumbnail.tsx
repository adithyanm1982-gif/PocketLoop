'use client';
import { useState } from 'react';
import { getVisual } from '@/lib/dishVisuals';

/** Rounded food image with fade-in; falls back to gradient + emoji if the image is missing or fails. */
export function DishThumbnail({ id, name, size = 88, className = '' }: { id: string; name: string; size?: number; className?: string }) {
  const v = getVisual(id);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const showImg = !!v.imageUrl && !failed;
  return (
    <div
      role="img"
      aria-label={name}
      className={`relative shrink-0 overflow-hidden rounded-2xl ${className}`}
      style={{ width: size, height: size, background: v.fallbackGradient }}
    >
      <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center" style={{ fontSize: size * 0.42 }}>{v.emoji}</span>
      {showImg && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={v.imageUrl}
          alt=""
          loading="lazy"
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${loaded ? 'opacity-100' : 'opacity-0'}`}
        />
      )}
    </div>
  );
}
