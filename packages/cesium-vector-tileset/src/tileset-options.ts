import type { StyleSpecification as NativeStyleSpecification } from '@maplibre/maplibre-gl-style-spec';
import type { HeightReference } from 'cesium';
import type { AnySourceSpecification } from './source/source';
import type { RequestTransformFunction } from './util/request';

/** A MapLibre style with the tileset's declarative Canvas source support. */
export type TilesetStyleSpecification = Omit<NativeStyleSpecification, 'sources'> & {
  sources: Record<string, AnySourceSpecification>;
};

/** Style layer types whose features can be picked. */
export type PickableLayerType = 'fill' | 'line' | 'circle' | 'symbol' | 'fill-extrusion' | 'raster';

/** `true` or `false` for every pickable type, or per-type switches where omitted types stay disabled. */
export type TilesetPickingOptions = boolean | Partial<Record<PickableLayerType, boolean>>;

export interface CesiumVectorTilesetOptions {
  style: TilesetStyleSpecification;
  /** Whether the tileset is shown. Defaults to true. */
  show?: boolean;
  /** Native Cesium picking by style layer type. Defaults to false; omitted types are disabled. */
  allowPicking?: TilesetPickingOptions;
  /** Estimated GPU cache budget in bytes. Defaults to 256 MiB; active tiles are retained. */
  gpuMemoryBudgetBytes?: number;
  /** Transforms style, tile, sprite, glyph and source requests before loading. */
  transformRequest?: RequestTransformFunction;
  /**
   * Number of zoom levels above a vector source's max zoom for which tiles
   * are re-parsed from the deepest available tile, keeping deep zoom crisp
   * instead of upscaled. Defaults to 4.
   */
  zoomLevelsToOverscale?: number;
  /**
   * Font family used to render CJK ideographs locally (client-side SDF)
   * instead of fetching their glyph ranges from the style's glyph server.
   * Defaults to `'sans-serif'`; pass `false` to use the glyph server for
   * every character.
   */
  localIdeographFontFamily?: string | false;
  /**
   * Drapes fill polygons onto terrain or 3D Tiles through the scene's vector
   * provider when set to `CLAMP_TO_GROUND`, `CLAMP_TO_TERRAIN` or
   * `CLAMP_TO_3D_TILE`. Draping applies in 3D scene mode only. Defaults to
   * `HeightReference.NONE`, which draws geometry at ellipsoid height.
   *
   * Only plain fill polygons drape: circles, lines, symbols, extrusions and
   * patterns keep their ellipsoid heights, because Cesium's vector pipeline
   * only packs polygons and polylines.
   */
  heightReference?: HeightReference;
  /**
   * Whether the `attribution` of the drawn sources shows on screen, as
   * MapLibre shows it on the map, rather than in Cesium's attribution popup.
   * Defaults to true.
   */
  showCreditsOnScreen?: boolean;
}

export type CesiumVectorTilesetFromUrlOptions = Omit<CesiumVectorTilesetOptions, 'style'> & {
  /** Cancels style loading and initialization before the factory resolves. */
  signal?: AbortSignal;
};
