import type { Feature, FeatureFilter } from '@maplibre/maplibre-gl-style-spec';
import type { SymbolBucket } from '../../data/bucket-runtime';
import type { FeatureIndex } from '../../data/feature-index';
import type { CanonicalTileID, OverscaledTileID } from '../../tile/tile-id';
import type { SymbolTileGeometry } from './symbol-geometry';
import type { PlacementView } from './symbol-placement';
import { numericEvaluationFeature } from '../../data/evaluation-feature';
import { symbolSourceFeatureIndex } from './symbol-geometry';

type SymbolPair = SymbolTileGeometry['pairs'][number];

interface SymbolCameraFilterSource {
  geometry: SymbolTileGeometry;
  /** Layout zoom and the paint ranges that map instances to source features. */
  bucket: Pick<SymbolBucket, 'zoom' | 'text' | 'icon'>;
  /** Main-thread feature snapshot of the tile generation that produced the bucket. */
  featureIndex: FeatureIndex;
  sourceLayer: string;
  tileID: CanonicalTileID | OverscaledTileID;
}

/**
 * A symbol layer filter that uses `["pitch"]` or `["bearing"]` (MapLibre 6.21
 * Placement._passesCameraFilter). The worker keeps every feature of such a layer;
 * each full placement generation evaluates the filter per worker symbol with its
 * frozen camera, and a failing symbol is hidden without reserving collision space.
 *
 * Source features are resolved once per symbol and kept for the batch's lifetime:
 * the filter itself is evaluated again for every generation, since global state
 * referenced by the filter may change without a camera change.
 */
export class SymbolCameraFilter {
  readonly filter: FeatureFilter;

  private readonly _source: SymbolCameraFilterSource;

  private readonly _features = new Map<SymbolPair, Feature>();

  private _globalsView: PlacementView | undefined;

  private _globals: { zoom: number; pitch: number; bearing: number } | undefined;

  constructor(filter: FeatureFilter, source: SymbolCameraFilterSource) {
    this.filter = filter;
    this._source = source;
  }

  passes(pair: SymbolPair, view: PlacementView): boolean {
    const { tileID } = this._source;
    return this.filter.filter(this._globalsFor(view), this._feature(pair), 'canonical' in tileID
      ? tileID.canonical
      : tileID);
  }

  /**
   * MapLibre's expression globals: the tile's overscaled zoom (the bucket's layout
   * zoom, as for any other filter) and the camera's pitch and bearing in degrees.
   */
  private _globalsFor(view: PlacementView) {
    if (view !== this._globalsView || !this._globals) {
      if (view.pitch === undefined || view.bearing === undefined)
        throw new TypeError('A pitch or bearing symbol filter requires the frozen camera pitch and bearing');
      const bearing = view.bearing * 180 / Math.PI;
      this._globals = {
        zoom: this._source.bucket.zoom,
        pitch: view.pitch * 180 / Math.PI,
        // MapLibre wraps bearing into (-180, 180]; atan2 can return exactly -180.
        bearing: bearing === -180
          ? 180
          : bearing,
      };
      this._globalsView = view;
    }
    return this._globals;
  }

  private _feature(pair: SymbolPair): Feature {
    let feature = this._features.get(pair);
    if (feature)
      return feature;
    const { geometry, bucket, featureIndex, sourceLayer } = this._source;
    const part = pair.text >= 0
      ? 'text'
      : 'icon';
    const instances = geometry[part]?.instances;
    if (!instances)
      throw new Error(`Symbol pair references a missing ${part} half`);
    const index = symbolSourceFeatureIndex(bucket[part].programConfigurations.getFeatureRanges(), instances[pair[part]]);
    const source = index === undefined
      ? undefined
      : featureIndex.features.getFeature(sourceLayer, index);
    if (!source)
      throw new Error(`Symbol camera filter requires feature ${index} of ${sourceLayer}`);
    if (this.filter.needGeometry && !source.geometry)
      throw new Error(`Symbol camera filter requires the geometry of feature ${index} of ${sourceLayer}`);
    feature = numericEvaluationFeature({
      ...source,
      geometry: this.filter.needGeometry
        ? source.geometry
        : [],
    });
    this._features.set(pair, feature);
    return feature;
  }
}
