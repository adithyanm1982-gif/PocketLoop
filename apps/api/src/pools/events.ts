import { EventEmitter } from 'node:events';

/**
 * In-process "pool changed" bus. Events carry no data: each subscriber re-reads its own
 * privacy-filtered snapshot. Single API instance only.
 */
const bus = new EventEmitter();
bus.setMaxListeners(0);

export const publishPool = (poolId: string): void => {
  bus.emit(poolId);
};

export function subscribePool(poolId: string, fn: () => void): () => void {
  bus.on(poolId, fn);
  return () => {
    bus.off(poolId, fn);
  };
}
