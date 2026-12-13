import type { WorldCoordinateHelper } from '../../geo/world-coordinate-helper';
import type { SourceTileLod } from './source-tile-lod';
import { mercatorYfromLat } from '../../geo/mercator-coordinate';
import { MAX_TILE_ZOOM } from '../../geo/world-bounds';
import { OverscaledTileID } from '../../tile/tile-id';

export const MAX_LATITUDE = 85.051129;
const TILE_EDGE_EPSILON = 1e-8;

export interface TerrainHeightRange {
  readonly minimumHeight: number;
  readonly maximumHeight: number;
}

type TileVisibility = (id: OverscaledTileID, heights?: TerrainHeightRange) => boolean;

/** Cesium's rendered terrain tile already carries its tiling-scheme rectangle. */
interface GlobeQuadtreeTileLike {
  data?: { tileBoundingRegion?: TerrainHeightRange };
  level: number;
  x: number;
  y: number;
  rectangle: { west: number; south: number; east: number; north: number };
}

/** Only the rendered quadtree tiles belong in the source's visible covering. */
export interface GlobeLike {
  show?: boolean;
  _surface: { _tilesToRender: readonly GlobeQuadtreeTileLike[] };
}

/** Samples per side of a terrain rectangle when bounding it in a CRS world. */
const CRS_RECTANGLE_SAMPLES = 8;

function tilesForRectangle(
  rectangle: GlobeQuadtreeTileLike['rectangle'],
  maxZoom: number,
  world: WorldCoordinateHelper,
): OverscaledTileID[] {
  const longitudeSpan = rectangle.east >= rectangle.west
    ? rectangle.east - rectangle.west
    : rectangle.east - rectangle.west + 2 * Math.PI;
  const terrainZoom = Math.round(Math.log2(2 * Math.PI / longitudeSpan));
  if (world.descriptor.kind === 'crs')
    return crsTilesForRectangle(rectangle, longitudeSpan, terrainZoom, maxZoom, world);
  const zoom = Math.min(maxZoom, terrainZoom);
  const dimension = 2 ** zoom;
  const x0 = Math.floor((rectangle.west + Math.PI) / (2 * Math.PI) * dimension + TILE_EDGE_EPSILON);
  const x1 = Math.ceil((rectangle.west + longitudeSpan + Math.PI) / (2 * Math.PI) * dimension - TILE_EDGE_EPSILON) - 1;
  let y0: number;
  let y1: number;
  if (world.descriptor.kind === 'geographic') {
    // EPSG:4326 rows reach the poles; the rows past the south pole hold no ground.
    const north = rectangle.north * 180 / Math.PI;
    const south = rectangle.south * 180 / Math.PI;
    y0 = Math.max(0, Math.floor((90 - north) / 360 * dimension + TILE_EDGE_EPSILON));
    y1 = Math.min(world.rows(zoom) - 1, Math.ceil((90 - south) / 360 * dimension - TILE_EDGE_EPSILON) - 1);
  }
  else {
    const south = Math.max(-MAX_LATITUDE, rectangle.south * 180 / Math.PI);
    const north = Math.min(MAX_LATITUDE, rectangle.north * 180 / Math.PI);
    // Tiled globe sources extend their Mercator edge row to the poles. A
    // rendered terrain rectangle wholly in that cap still authorizes the row.
    const northCap = south >= MAX_LATITUDE;
    const southCap = north <= -MAX_LATITUDE;
    if (north <= south && !northCap && !southCap) {
      return [];
    }

    // Terrain rectangle edges and Mercator tile boundaries differ by a few
    // floating-point ulps. Ignore that sliver or adjacent source tiles become
    // visible at every otherwise exact edge.
    y0 = northCap
      ? 0
      : southCap
        ? dimension - 1
        : Math.max(0, Math.floor(mercatorYfromLat(north) * dimension + TILE_EDGE_EPSILON));
    y1 = northCap
      ? 0
      : southCap
        ? dimension - 1
        : Math.min(dimension - 1, Math.ceil(mercatorYfromLat(south) * dimension - TILE_EDGE_EPSILON) - 1);
  }
  const result: OverscaledTileID[] = [];
  for (let x = x0; x <= x1; x++) {
    const wrappedX = ((x % dimension) + dimension) % dimension;
    for (let y = y0; y <= y1; y++) {
      result.push(new OverscaledTileID(zoom, 0, zoom, wrappedX, y, world));
    }
  }
  return result;
}

/** The world-square bounds of a terrain rectangle and the unclamped source level matching its size. */
interface CrsRectangleBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  level: number;
}

/**
 * Projected bounds per world and terrain rectangle. Cesium keeps one rectangle
 * object per quadtree tile for the tile's lifetime, and a CRS world never
 * changes its projection, so the 81 proj4 samples of a rectangle are taken once
 * instead of every frame. `null` records a rectangle outside the CRS square.
 */
const crsRectangleBounds = new WeakMap<WorldCoordinateHelper, WeakMap<object, CrsRectangleBounds | null>>();

/**
 * A terrain rectangle in a bounded CRS square: the tiles under samples of
 * the rectangle, at the level whose tiles match the terrain tile's size.
 * Positions the CRS cannot project are left out.
 */
function crsTilesForRectangle(
  rectangle: GlobeQuadtreeTileLike['rectangle'],
  longitudeSpan: number,
  terrainZoom: number,
  maxZoom: number,
  world: WorldCoordinateHelper,
): OverscaledTileID[] {
  let byRectangle = crsRectangleBounds.get(world);
  if (!byRectangle) {
    byRectangle = new WeakMap();
    crsRectangleBounds.set(world, byRectangle);
  }
  let bounds = byRectangle.get(rectangle);
  if (bounds === undefined) {
    bounds = measureCrsRectangle(rectangle, longitudeSpan, terrainZoom, world);
    byRectangle.set(rectangle, bounds);
  }
  if (!bounds)
    return [];
  const { minX, maxX, minY, maxY, level } = bounds;
  const zoom = Math.max(0, Math.min(maxZoom, level));
  const dimension = 2 ** zoom;
  const x0 = Math.max(0, Math.floor(minX * dimension + TILE_EDGE_EPSILON));
  const x1 = Math.min(dimension - 1, Math.ceil(maxX * dimension - TILE_EDGE_EPSILON) - 1);
  const y0 = Math.max(0, Math.floor(minY * dimension + TILE_EDGE_EPSILON));
  const y1 = Math.min(dimension - 1, Math.ceil(maxY * dimension - TILE_EDGE_EPSILON) - 1);
  const result: OverscaledTileID[] = [];
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++)
      result.push(new OverscaledTileID(zoom, 0, zoom, x, y, world));
  }
  return result;
}

function measureCrsRectangle(
  rectangle: GlobeQuadtreeTileLike['rectangle'],
  longitudeSpan: number,
  terrainZoom: number,
  world: WorldCoordinateHelper,
): CrsRectangleBounds | null {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let column = 0; column <= CRS_RECTANGLE_SAMPLES; column++) {
    for (let row = 0; row <= CRS_RECTANGLE_SAMPLES; row++) {
      const lng = (rectangle.west + longitudeSpan * column / CRS_RECTANGLE_SAMPLES) * 180 / Math.PI;
      const lat = (rectangle.south + (rectangle.north - rectangle.south) * row / CRS_RECTANGLE_SAMPLES) * 180 / Math.PI;
      let point: { x: number; y: number };
      try {
        point = world.worldFromLngLat(lng, lat);
      }
      catch {
        continue;
      }
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y))
        continue;
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
      minY = Math.min(minY, point.y);
      maxY = Math.max(maxY, point.y);
    }
  }
  if (!(maxX > 0 && minX < 1 && maxY > 0 && minY < 1))
    return null;
  const centerLng = (rectangle.west + longitudeSpan / 2) * 180 / Math.PI;
  const centerLat = (rectangle.south + rectangle.north) / 2 * 180 / Math.PI;
  // The CRS may not answer at the centre of a rectangle it only partly covers;
  // the terrain level then still bounds the node the LOD refines.
  const levelOffset = Math.log2(world.mercatorScale(centerLng, centerLat));
  const level = Math.round(terrainZoom - (Number.isFinite(levelOffset)
    ? levelOffset
    : 0));
  return { minX, maxX, minY, maxY, level };
}

/**
 * Resolve one node of the covering, with MapLibre's coveringTiles rule: cull a
 * node the frustum cannot see, split it while its level is still below the
 * level the LOD wants there, and emit the node itself as soon as it is not.
 *
 * An upwards walk to the first satisfied ancestor is equivalent only for nodes
 * that sit at or above that level. On a rectangle the globe has coarsened, the
 * walk's answer is the rectangle's own tile and nothing refines it, so the
 * source level follows Cesium's screen space error rather than the camera.
 */
function collectCovering(
  id: OverscaledTileID,
  ceiling: number,
  lod: SourceTileLod,
  visible: TileVisibility,
  heights: TerrainHeightRange | undefined,
  seen: Set<string>,
  out: OverscaledTileID[],
  rendered: boolean,
): void {
  // Cesium's rendered rectangles are already chosen, but only at their own
  // level: its coarse rectangles stand for their whole ground extent, however
  // little of it is on screen. Splitting them without the frustum test would
  // resolve a level-0 rectangle down to the LOD's level over the whole world.
  if (!visible(id, heights)) {
    return;
  }
  if (id.overscaledZ < Math.min(lod.desiredZoom(id), ceiling)) {
    // Every ancestor decision is shared by the four children, so either all of
    // them split or none does; nothing here can leave a quarter uncovered.
    for (const child of id.children(ceiling)) {
      collectCovering(child, ceiling, lod, visible, heights, seen, out, false);
    }
    return;
  }
  // A rendered rectangle authorizes area, not level: unlike a node reached by
  // splitting, its tile can be far finer than the LOD wants and must still
  // resolve upwards, or terrain detail alone would set the source level. A node
  // the split reached needs no walk, but still resolves to the generation the
  // source parses at that level, so that a coarser rectangle cannot name
  // different tiles than the finer ones it replaced.
  const selected = rendered
    ? lod.select(id)
    : lod.resolve(id);
  if (selected === undefined) {
    return;
  }
  if (!seen.has(selected.key)) {
    seen.add(selected.key);
    out.push(selected);
  }
}

/**
 * Map Cesium's rendered globe tiles onto the MVT source pyramid.
 *
 * The globe authorizes the area, through the rectangles it actually rendered,
 * and the LOD authorizes the level. Keeping the globe's own quadtree level out
 * of the level decision is what makes the covering independent of Cesium's
 * screen space error: a coarser rectangle covers the same ground, so it
 * resolves to the same tiles as the finer ones it replaced. `visible` must be
 * the frame's frustum test, which is what keeps a rectangle's ground extent
 * from being resolved in full.
 */
export function globeVisibleTileIDs(
  globe: GlobeLike,
  world: WorldCoordinateHelper,
  minZoom: number,
  targetZoom: number,
  lod?: SourceTileLod,
  visible?: TileVisibility,
): OverscaledTileID[] {
  if (globe.show === false) {
    return [];
  }
  const seen = new Set<string>();
  const result: OverscaledTileID[] = [];
  const ceiling = Math.min(lod?.maxZoom ?? targetZoom, MAX_TILE_ZOOM);
  const onScreen = visible ?? (() => true);
  for (const tile of globe._surface._tilesToRender) {
    for (const root of tilesForRectangle(tile.rectangle, ceiling, world)) {
      if (lod) {
        collectCovering(root, ceiling, lod, onScreen, tile.data?.tileBoundingRegion, seen, result, true);
      }
      else if (!seen.has(root.key)) {
        seen.add(root.key);
        result.push(root);
      }
    }
  }
  // Terrain rectangles seed the traversal even below source minzoom. Only
  // selected source nodes must satisfy it, including the no-LOD path.
  return result.filter(id => id.canonical.z >= minZoom);
}
