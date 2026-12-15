/** Demo clock: real time plus an offset that only POST /admin/time/advance moves forward. In memory. */
let offsetMs = 0;

export const simNow = (): Date => new Date(Date.now() + offsetMs);
export const advanceClockTo = (target: Date): void => {
  offsetMs = Math.max(offsetMs, target.getTime() - Date.now());
};
export const resetClock = (): void => {
  offsetMs = 0;
};
