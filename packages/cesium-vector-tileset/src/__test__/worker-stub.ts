// jsdom has no Worker. Unit tests inject buckets directly and never need a
// worker reply, but Style starts its dispatcher on construction and reports a
// failed worker start as an error that rejects tileset readiness. A worker that
// accepts messages and never answers matches what these tests exercise; tests
// that need replies drive a WorkerChannel against their own endpoint.
class SilentWorker extends EventTarget {
  postMessage(): void {}
  terminate(): void {}
}

globalThis.Worker ??= SilentWorker as unknown as typeof Worker;
