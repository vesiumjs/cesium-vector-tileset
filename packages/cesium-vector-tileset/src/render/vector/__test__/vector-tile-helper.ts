import type { FillStyleLayer } from '../../../style/style-layer/fill-style-layer';
import type { CanonicalTileID } from '../../../tile/tile-id';
import type { VectorTileBuildInput } from '../vector-tile-builder';
import type { VectorCollection, VectorTileRenderer } from '../vector-tile-renderer';
import Point from '@mapbox/point-geometry';
import { SceneMode } from 'cesium';
import { FillBucket } from '../../../data/bucket/fill-bucket';
import { UNBOUNDED_BUDGET } from '../../scene/frame-budget';

/** Run the production build protocol synchronously for renderer tests. */
export function buildVectorTile(
  renderer: VectorTileRenderer,
  input: Omit<VectorTileBuildInput, 'mode' | 'styleZoom'> & Partial<Pick<VectorTileBuildInput, 'mode' | 'styleZoom'>>,
): VectorCollection | null {
  const state = renderer.beginTileBuild({ mode: SceneMode.SCENE3D, styleZoom: 0, ...input });
  let complete = renderer.advanceTileBuild(state, UNBOUNDED_BUDGET);
  while (!complete) complete = renderer.advanceTileBuild(state, UNBOUNDED_BUDGET);
  return renderer.commitTileBuild(state);
}

/** A worker-shaped fill bucket holding one polygon that covers the whole 4096-extent tile. */
export function squareFillBucket(layer: FillStyleLayer, zoom: number, canonical: CanonicalTileID): FillBucket {
  // Only the fields FillBucket reads on the main thread; the rest are worker parse options.
  const bucket = new FillBucket({
    layers: [layer],
    zoom,
  } as never);
  bucket.addFeature({} as never, [
    [
      new Point(0, 0),
      new Point(4096, 0),
      new Point(4096, 4096),
      new Point(0, 4096),
    ],
  ], 0, canonical, {});
  return bucket;
}
