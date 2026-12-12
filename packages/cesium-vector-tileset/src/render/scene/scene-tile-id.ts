declare const sceneTileIdBrand: unique symbol;

/**
 * One source tile's identity across scene residency, publication and every
 * render track: the source id and the `OverscaledTileID.key` (which already
 * carries z/x/y, wrap and world) joined by `/`. The brand keeps other
 * slash-joined keys (memory-budget entries, raster coverage, bucket geometry)
 * from being used in its place.
 * @internal
 */
export type SceneTileId = string & { readonly [sceneTileIdBrand]: true };

export function sceneTileId(sourceId: string, tileKey: string): SceneTileId {
  return `${sourceId}/${tileKey}` as SceneTileId;
}

/** Tile keys never contain `/`; source ids may, so split at the last one. */
export function sceneTileSourceId(tileId: SceneTileId): string {
  return tileId.slice(0, tileId.lastIndexOf('/'));
}

export function sceneTileKey(tileId: SceneTileId): string {
  return tileId.slice(tileId.lastIndexOf('/') + 1);
}
