import type { FeatureIndex } from '../../data/feature-index';
import type { StyleLayer } from '../../style/style-layer';
import type { PickableLayerType, TilesetPickingOptions } from '../../tileset-options';
import type { TilesetPickObject } from '../../tileset-types';
import { GEOJSON_TILE_LAYER_NAME } from '../../data/feature-index';

/** Tile feature of each geometry instance id created by {@link FeaturePicking.instanceId}. */
const instanceFeatureIndices = new WeakMap<object, number>();

/** Tile feature index behind a geometry instance or pick id from {@link FeaturePicking.instanceId}. */
export function instanceFeatureIndex(id: unknown): number {
  const featureIndex = typeof id === 'object' && id !== null
    ? instanceFeatureIndices.get(id)
    : undefined;
  if (featureIndex === undefined)
    throw new Error('Geometry instance id was not created by FeaturePicking.instanceId');
  return featureIndex;
}

/** Construction-time policy and feature metadata shared by all render tracks. */
export class FeaturePicking {
  private readonly _options: TilesetPickingOptions;

  constructor(options: TilesetPickingOptions = false) {
    this._options = typeof options === 'boolean'
      ? options
      : { ...options };
  }

  enabled(type: PickableLayerType): boolean {
    return typeof this._options === 'boolean'
      ? this._options
      : this._options[type] === true;
  }

  feature(layer: StyleLayer, index: FeatureIndex | undefined, featureIndex: number): TilesetPickObject {
    if (!index)
      throw new Error(`Picking layer ${layer.id} requires its tile feature index`);
    const sourceLayer = layer.sourceLayer ?? GEOJSON_TILE_LAYER_NAME;
    const feature = index.features.getFeature(sourceLayer, featureIndex);
    if (!feature)
      throw new Error(`Picking feature ${featureIndex} in ${sourceLayer} is unavailable`);
    return {
      type: layer.type as PickableLayerType,
      layerId: layer.id,
      source: layer.source!,
      ...(layer.sourceLayer
        ? { sourceLayer: layer.sourceLayer }
        : {}),
      featureId: index.getId(feature, sourceLayer),
      properties: feature.properties,
    };
  }

  /**
   * Native returns a geometry instance id verbatim as `scene.pick(...).id`,
   * so the id holds only the public pick object, or nothing when the type is
   * not pickable. Its identity is also Native's key for instance attributes;
   * paint updates and drillPick replay recover the tile feature through
   * {@link instanceFeatureIndex}.
   */
  instanceId(type: PickableLayerType, layer: StyleLayer, index: FeatureIndex | undefined, featureIndex: number): object {
    const id = this.enabled(type)
      ? this.feature(layer, index, featureIndex)
      : {};
    instanceFeatureIndices.set(id, featureIndex);
    return id;
  }

  raster(layer: StyleLayer): TilesetPickObject {
    return {
      type: 'raster',
      layerId: layer.id,
      source: layer.source!,
      properties: {},
    };
  }
}
