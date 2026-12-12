import type { Scene } from 'cesium';

/**
 * Calls `read` after rendered frames, at most once per `interval` ms.
 *
 * With `requestRenderMode` an idle scene renders no frames, so readouts cost
 * nothing and never request frames themselves. The trailing timer still
 * reports the state after the last frame. Returns a function that stops it.
 */
export function sampleRenderedFrames(scene: Scene, interval: number, read: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const removeListener = scene.postRender.addEventListener(() => {
    timer ??= setTimeout(() => {
      timer = undefined;
      read();
    }, interval);
  });
  return () => {
    removeListener();
    clearTimeout(timer);
  };
}
