'use client';
import { useState } from 'react';
import { notFound } from 'next/navigation';
import {
  SimulatedBadge, PoweredByAttribution, SegmentedModeToggle, SwiggyButton, ProductCardShell,
  CoinPreviewPill, StockPulseBadge, ShimmerSkeleton, type Mode,
} from '@/components/swiggy-ui';

/** Dev-only showcase (404 in production). New isolated route; touches no existing routing. */
export default function UiPreview() {
  if (process.env.NODE_ENV === 'production') notFound();
  const [mode, setMode] = useState<Mode>('MEALS');
  const [coins, setCoins] = useState(3);
  return (
    <div className="sg-root mx-auto max-w-md space-y-5 bg-white p-4">
      <h1 className="sg-heading text-xl">Swiggy UI kit preview</h1>
      <SegmentedModeToggle value={mode} onChange={setMode} />
      <div className="flex flex-wrap gap-2"><SimulatedBadge /><SimulatedBadge variant="assumption" />
        <PoweredByAttribution brand="swiggy" /><PoweredByAttribution brand="instamart" /><PoweredByAttribution brand="dineout" /></div>
      <div className="flex flex-wrap gap-2">
        <SwiggyButton>Primary</SwiggyButton><SwiggyButton variant="secondary">Secondary</SwiggyButton>
        <SwiggyButton variant="ghost">Ghost</SwiggyButton><SwiggyButton variant="dineout">Dineout</SwiggyButton>
        <SwiggyButton loading>Loading</SwiggyButton><SwiggyButton disabled>Disabled</SwiggyButton>
      </div>
      <div className="flex flex-wrap gap-3"><StockPulseBadge state="LOW" /><StockPulseBadge state="IN_STOCK" /><StockPulseBadge state="PAUSED" /><StockPulseBadge state="LIVE" /></div>
      <div className="flex items-center gap-2"><CoinPreviewPill coins={coins} />
        <SwiggyButton variant="ghost" onClick={() => setCoins((c) => (c % 10) + 1)}>+1</SwiggyButton></div>
      <div className="grid grid-cols-2 gap-3">
        <ProductCardShell title="Catalog item" subtitle="500 g" price="₹49" badge={<StockPulseBadge state="LOW" />} image={<div className="h-full w-full bg-sg-im-tint" />} />
        <ShimmerSkeleton />
      </div>
      <ShimmerSkeleton variant="row" />
    </div>
  );
}
