import { create } from 'zustand';
import type { RobotState } from '@/components/RobotMascot';

export type RobotClip = 'idle' | 'attentive' | 'handshake' | 'walk' | 'dance' | 'thinking' | 'shake' | 'clap' | 'thumbs';
type Burst = 'handshake' | 'dance' | 'walk' | 'clap' | 'thumbs';

interface RobotStore {
  burst: Burst | null;
  walking: boolean;
  seasonal: boolean;
  ready: boolean;
  triggerDance: (ms?: number) => void;
  triggerHandshake: (ms?: number) => void;
  triggerWalk: (ms?: number) => void;
  triggerClap: (ms?: number) => void;
  triggerThumbs: (ms?: number) => void;
  setWalking: (walking: boolean) => void;
  toggleSeasonal: () => void;
  setReady: (ready: boolean) => void;
}

let timer: ReturnType<typeof setTimeout> | undefined;

export const useRobotStore = create<RobotStore>((set) => {
  const play = (burst: Burst, ms: number) => {
    clearTimeout(timer);
    set({ burst });
    timer = setTimeout(() => set({ burst: null }), ms);
  };
  return {
    burst: null,
    walking: false,
    seasonal: false,
    ready: false,
    triggerDance: (ms = 2200) => play('dance', ms),
    triggerHandshake: (ms = 1600) => play('handshake', ms),
    triggerWalk: (ms = 900) => set((s) => { if (!s.burst) play('walk', ms); return {}; }),
    triggerClap: (ms = 1800) => play('clap', ms),
    triggerThumbs: (ms = 1600) => play('thumbs', ms),
    setWalking: (walking) => set({ walking }),
    toggleSeasonal: () => set((s) => ({ seasonal: !s.seasonal })),
    setReady: (ready) => set({ ready }),
  };
});

const BASE: Record<RobotState, RobotClip> = {
  idle: 'idle', listening: 'attentive', thinking: 'thinking', responding: 'thumbs', error: 'shake',
};

/** Priority: error, then a triggered burst, then walking, then the assistant state. */
export function resolveClip(state: RobotState, burst: Burst | null, walking: boolean): RobotClip {
  if (state === 'error') return 'shake';
  return burst ?? (walking ? 'walk' : BASE[state]);
}