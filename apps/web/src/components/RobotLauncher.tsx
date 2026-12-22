'use client';
import { useEffect, useState } from 'react';
import { resolveClip, useRobotStore } from '@/lib/robot-store';
import type { RobotState } from './RobotMascot';

let cutout: Promise<string> | undefined;

/** Removes the white background, starting from the edges so the white armour stays. */
const loadCutout = () =>
  (cutout ??= new Promise<string>((resolve) => {
    const img = new Image();
    img.onerror = () => resolve('/robot.png');
    img.onload = () => {
      const c = document.createElement('canvas');
      const w = (c.width = img.width), h = (c.height = img.height);
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0);
      const data = g.getImageData(0, 0, w, h);
      const d = data.data;
      const stack: number[] = [];
      for (let x = 0; x < w; x++) stack.push(x, (h - 1) * w + x);
      for (let y = 0; y < h; y++) stack.push(y * w, y * w + w - 1);
      stack.push(Math.round(h * 0.371) * w + Math.round(w * 0.411)); // gap between arm and body
      while (stack.length) {
        const i = stack.pop()!, k = i * 4;
        if (!d[k + 3] || Math.min(d[k]!, d[k + 1]!, d[k + 2]!) < 247) continue;
        d[k + 3] = 0;
        if (i % w) stack.push(i - 1);
        if (i % w < w - 1) stack.push(i + 1);
        if (i >= w) stack.push(i - w);
        if (i < w * (h - 1)) stack.push(i + w);
      }
      g.putImageData(data, 0, 0);
      resolve(c.toDataURL());
    };
    img.src = '/robot.png';
  }));

const CSS = `
.bot { animation: bot-fly 3.2s ease-in-out infinite; transform-origin: 50% 60%; }
.bot-attentive { animation: bot-lean 1.6s ease-in-out infinite; }
.bot-thinking { animation: bot-scan 1.8s ease-in-out infinite; }
.bot-walk { animation: bot-dash .5s ease-in-out infinite alternate; }
.bot-handshake, .bot-thumbs { animation: bot-salute 1.2s ease-in-out; }
.bot-clap, .bot-dance { animation: bot-boost .8s ease-in-out 2; }
.bot-shake { animation: bot-shake .35s linear 3; }
.bot-jet { position: absolute; bottom: -2px; left: 25%; width: 50%; height: 9px; border-radius: 50%; background: radial-gradient(#FFB347, transparent 70%); animation: bot-jet .4s ease-in-out infinite alternate; }
@keyframes bot-fly { 50% { transform: translateY(-9px) rotate(-1.5deg); } }
@keyframes bot-lean { 50% { transform: translateY(-5px) rotate(4deg); } }
@keyframes bot-scan { 25% { transform: translateY(-5px) rotateY(18deg); } 75% { transform: translateY(-5px) rotateY(-18deg); } }
@keyframes bot-dash { from { transform: translateY(-3px) rotate(-6deg); } to { transform: translateY(-9px) rotate(-8deg); } }
@keyframes bot-salute { 40% { transform: translateY(-10px) rotate(7deg); } }
@keyframes bot-boost { 50% { transform: translateY(-16px); } }
@keyframes bot-shake { 25% { transform: translateX(-4px); } 75% { transform: translateX(4px); } }
@keyframes bot-jet { to { opacity: .35; transform: scaleX(.7); } }
@media (prefers-reduced-motion: reduce) { .bot, .bot-jet { animation: none !important; } }
`;

export function RobotLauncher({ state, paused }: { state: RobotState; paused: boolean }) {
  const [src, setSrc] = useState('');
  const burst = useRobotStore((s) => s.burst);
  const walking = useRobotStore((s) => s.walking);
  useEffect(() => { void loadCutout().then(setSrc); }, []);
  return (
    <span aria-hidden="true" className="pointer-events-none absolute inset-0 block">
      <style>{CSS}</style>
      {src && !paused && (
        <>
          <span className="bot-jet" />
          <img src={src} alt="" className={`bot bot-${resolveClip(state, burst, walking)} relative h-full w-full object-contain`} />
        </>
      )}
    </span>
  );
}