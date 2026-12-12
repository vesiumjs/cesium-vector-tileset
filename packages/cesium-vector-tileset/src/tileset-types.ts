import type { PickableLayerType } from './tileset-options';

/**
 * Feature metadata Cesium returns as a picked object's `id` (`scene.pick`,
 * `scene.drillPick`) when picking is enabled for the layer's type.
 */
export interface TilesetPickObject {
  type: PickableLayerType;
  layerId: string;
  source: string;
  sourceLayer?: string;
  featureId?: number | string;
  properties: Record<string, unknown>;
}

/** Picked raster tile; raster layers carry no feature properties. */
export type RasterPickObject = TilesetPickObject & { type: 'raster' };

/** Unpremultiplied RGBA pixels for a named style image. */
export interface TilesetImage {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}

export interface TilesetImageOptions {
  pixelRatio?: number;
  sdf?: boolean;
  stretchX?: Array<[number, number]>;
  stretchY?: Array<[number, number]>;
  content?: [number, number, number, number];
}

/** Cached tile, rendering and allocation counters from the last update. */
export interface TilesetStats {
  renderableTiles: number;
  pendingPublishes: number;
  bucket: { tiles: number; collections: number; retiredTiles: number };
  symbol: { tiles: number; fadingTiles: number; retiredTiles: number; primitives: number };
  pattern: { tiles: number; retiredTiles: number; layerCollections: number };
  raster: { tiles: number; layerCollections: number };
  featureIndexes: number;
  gpuMemory: { totalBytes: number; maxBytes: number; entries: number; evictions: number };
  renderPassGpuBytes: number;
  submittedCommands: number;
}
