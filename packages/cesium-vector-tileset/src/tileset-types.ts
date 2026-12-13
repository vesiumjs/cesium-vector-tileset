import type { PickableLayerType } from './tileset-options';

/**
 * Feature metadata Cesium returns as a picked object's `id` (`scene.pick`,
 * `scene.drillPick`) when picking is enabled for the layer's type.
 */
export interface TilesetPickObject {
  /** Type of the style layer that drew the feature. */
  type: PickableLayerType;
  /** Style layer ID. */
  layerId: string;
  /** Style source ID. */
  source: string;
  /** Layer name inside the vector tile, for layers that set `source-layer`. */
  sourceLayer?: string;
  /** Feature ID from the tile data or the source's `promoteId`, when present. */
  featureId?: number | string;
  /** Feature properties from the tile data. */
  properties: Record<string, unknown>;
}

/** Picked raster tile. Raster layers have no features, so `properties` is always `{}`. */
export type RasterPickObject = TilesetPickObject & { type: 'raster' };

/** Identifies one feature of a source for feature state, as in MapLibre's `setFeatureState`. */
export interface TilesetFeatureIdentifier {
  /** Style source ID. */
  source: string;
  /** Layer name inside the vector tile; required for vector sources and not allowed for GeoJSON sources. */
  sourceLayer?: string;
  /**
   * Feature ID from the tile data or the source's `promoteId`. Required except
   * for {@link CesiumVectorTileset.removeFeatureState}, where omitting it
   * clears the state of every feature in the source (layer).
   */
  id?: number | string;
}

/** Unpremultiplied RGBA pixels for a named style image. */
export interface TilesetImage {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}

/** How a style image is scaled, tinted and stretched, as in MapLibre's `addImage`. */
export interface TilesetImageOptions {
  /** Ratio of image pixels to CSS pixels. Defaults to 1. */
  pixelRatio?: number;
  /** Treats the image as a signed distance field that `icon-color` can tint. Defaults to false. */
  sdf?: boolean;
  /** Horizontal `[from, to]` pixel ranges that stretch for `icon-text-fit`. */
  stretchX?: Array<[number, number]>;
  /** Vertical `[from, to]` pixel ranges that stretch for `icon-text-fit`. */
  stretchY?: Array<[number, number]>;
  /** `[left, top, right, bottom]` pixel box that `icon-text-fit` fits text into. */
  content?: [number, number, number, number];
}

/**
 * Cached tile, rendering and allocation counters from the last update.
 * "Retired" tiles have left the view but keep their GPU resources for a
 * cheap return; they are the first to go when the GPU budget overflows.
 */
export interface TilesetStats {
  /** Tiles of all sources that can currently cover the view. */
  renderableTiles: number;
  /** Tiles still being prepared for the scene. */
  pendingPublishes: number;
  /** Solid fills, lines, circles and extrusions: tiles in the scene, their Cesium collections, retired tiles. */
  bucket: { tiles: number; collections: number; retiredTiles: number };
  /** Labels and icons: tiles in the scene, tiles fading out, retired tiles, Cesium primitives. */
  symbol: { tiles: number; fadingTiles: number; retiredTiles: number; primitives: number };
  /** Pattern fills and lines: tiles in the scene, retired tiles, per-layer collections. */
  pattern: { tiles: number; retiredTiles: number; layerCollections: number };
  /** Raster tiles in the scene and per-layer collections. */
  raster: { tiles: number; layerCollections: number };
  /** Tiles holding a feature index for picking. */
  featureIndexes: number;
  /** Estimated tile GPU memory against the budget, in bytes, with the number of tracked entries and evictions so far. */
  gpuMemory: { totalBytes: number; maxBytes: number; entries: number; evictions: number };
  /** Terrain textures and offscreen render targets for translucent extrusions, in bytes, outside the tile budget. */
  renderPassGpuBytes: number;
  /** Draw commands this tileset submitted in its last frame, before Cesium's culling. */
  submittedCommands: number;
}
