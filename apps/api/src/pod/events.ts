import { EventEmitter } from 'node:events';

/** In-process "pod order changed" bus (same pattern as pools/events.ts). Events carry no data: each subscriber re-reads its own snapshot. */
const bus = new EventEmitter();
bus.setMaxListeners(0);

export const publishPodOrder = (orderId: string): void => { bus.emit(orderId); };

export function subscribePodOrder(orderId: string, fn: () => void): () => void {
  bus.on(orderId, fn);
  return () => { bus.off(orderId, fn); };
}
