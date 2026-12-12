import type { TileWorker } from './tile-worker';

export interface TileWorkerScope {
  worker: TileWorker;
}

/**
 * Identifies the library worker global scope.
 *
 * @returns `true` inside a web worker.
 */
export function isWorker(self: unknown): self is TileWorkerScope {
  // @ts-expect-error WorkerGlobalScope is only defined inside a worker context
  return typeof WorkerGlobalScope !== 'undefined' && typeof self !== 'undefined' && self instanceof WorkerGlobalScope;
}
