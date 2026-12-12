import type { Rectangle } from 'cesium';
import { Cartesian2, EllipsoidTerrainProvider } from 'cesium';

/**
 * Cesium's rendered terrain, read through private instance fields because
 * Cesium has no public per-point height query that matches the drawn mesh
 * without a ray cast (`Globe.getHeight`) or a time-sliced update
 * (`Scene.updateHeight`). The fields mirror what `Globe.getHeight` itself
 * walks in Cesium 26.4: `_surface._levelZeroTiles`, the quadtree's raw child
 * fields, and `GlobeSurfaceTile.renderedMesh` (the loaded or fill mesh that
 * is actually drawn). Re-check them when upgrading Cesium.
 */
interface TerrainEncoding {
  decodeHeight: (vertices: ArrayLike<number>, index: number) => number;
  decodeTextureCoordinates: (vertices: ArrayLike<number>, index: number, result: Cartesian2) => Cartesian2;
}
interface TerrainMesh {
  readonly vertices: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  readonly indexCountWithoutSkirts: number;
  readonly encoding: TerrainEncoding;
}
interface TerrainTile {
  readonly rectangle: Rectangle;
  readonly data?: { readonly renderedMesh?: TerrainMesh };
  readonly _southwestChild?: TerrainTile;
  readonly _southeastChild?: TerrainTile;
  readonly _northwestChild?: TerrainTile;
  readonly _northeastChild?: TerrainTile;
}
export interface TerrainGlobe {
  show?: boolean;
  terrainProvider?: object;
  _surface: { _levelZeroTiles?: readonly TerrainTile[] };
}
export interface TerrainScene {
  globe?: TerrainGlobe;
  verticalExaggeration?: number;
  verticalExaggerationRelativeHeight?: number;
}

/**
 * Exact heights of one drawn terrain mesh. Triangles are bucketed in a
 * uniform grid of the tile's texture coordinates, so a lookup tests a few
 * triangles and interpolates the same vertices the GPU draws (before
 * vertical exaggeration, which Cesium applies in its vertex shader).
 */
interface MeshHeights {
  /** Tile texture coordinates (u east, v north, both 0..1) and raw heights, per vertex. */
  u: Float64Array;
  v: Float64Array;
  height: Float64Array;
  /** Surface triangles without skirts, three vertex indices each. */
  triangles: Uint32Array;
  /** Cells per side, CSR offsets into `cellTriangles` and the triangle ordinals. */
  cells: number;
  cellStarts: Uint32Array;
  cellTriangles: Uint32Array;
}

const meshHeights = new WeakMap<TerrainMesh, MeshHeights>();
const scratchCoordinates = new Cartesian2();

function heightsOf(mesh: TerrainMesh): MeshHeights {
  const cached = meshHeights.get(mesh);
  if (cached)
    return cached;
  const { vertices, indices, indexCountWithoutSkirts, encoding } = mesh;
  if (!vertices || !indices || !encoding || !(indexCountWithoutSkirts > 0))
    throw new Error('cesium-vector-tileset: Cesium terrain mesh no longer exposes vertices, indices and encoding for symbol heights');
  // Skirt vertices follow the surface ones. Count the surface vertices from
  // the surface triangles: Cesium's synchronous heightmap mesh leaves
  // vertexCountWithoutSkirts undefined.
  let vertexCount = 0;
  for (let index = 0; index < indexCountWithoutSkirts; index++)
    vertexCount = Math.max(vertexCount, indices[index] + 1);
  const u = new Float64Array(vertexCount);
  const v = new Float64Array(vertexCount);
  const height = new Float64Array(vertexCount);
  for (let index = 0; index < vertexCount; index++) {
    const coordinates = encoding.decodeTextureCoordinates(vertices, index, scratchCoordinates);
    u[index] = coordinates.x;
    v[index] = coordinates.y;
    height[index] = encoding.decodeHeight(vertices, index);
  }
  const triangleCount = Math.floor(indexCountWithoutSkirts / 3);
  const triangles = new Uint32Array(triangleCount * 3);
  for (let index = 0; index < triangles.length; index++)
    triangles[index] = indices[index];
  // About two triangles per cell keeps both the build and each lookup short.
  const cells = Math.max(1, Math.min(64, Math.round(Math.sqrt(triangleCount / 2))));
  // Cell bounds per triangle (x0, x1, y0, y1), shared by the count and fill passes.
  const ranges = new Int32Array(triangleCount * 4);
  const counts = new Uint32Array(cells * cells + 1);
  for (let triangle = 0; triangle < triangleCount; triangle++) {
    const a = triangles[triangle * 3];
    const b = triangles[triangle * 3 + 1];
    const c = triangles[triangle * 3 + 2];
    const x0 = Math.min(cells - 1, Math.max(0, Math.floor(Math.min(u[a], u[b], u[c]) * cells)));
    const x1 = Math.min(cells - 1, Math.max(0, Math.floor(Math.max(u[a], u[b], u[c]) * cells)));
    const y0 = Math.min(cells - 1, Math.max(0, Math.floor(Math.min(v[a], v[b], v[c]) * cells)));
    const y1 = Math.min(cells - 1, Math.max(0, Math.floor(Math.max(v[a], v[b], v[c]) * cells)));
    ranges[triangle * 4] = x0;
    ranges[triangle * 4 + 1] = x1;
    ranges[triangle * 4 + 2] = y0;
    ranges[triangle * 4 + 3] = y1;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++)
        counts[y * cells + x + 1]++;
    }
  }
  for (let cell = 1; cell < counts.length; cell++)
    counts[cell] += counts[cell - 1];
  const cellStarts = counts.slice();
  const cellTriangles = new Uint32Array(counts[counts.length - 1]);
  for (let triangle = 0; triangle < triangleCount; triangle++) {
    for (let y = ranges[triangle * 4 + 2]; y <= ranges[triangle * 4 + 3]; y++) {
      for (let x = ranges[triangle * 4]; x <= ranges[triangle * 4 + 1]; x++)
        cellTriangles[counts[y * cells + x]++] = triangle;
    }
  }
  const result = {
    u,
    v,
    height,
    triangles,
    cells,
    cellStarts,
    cellTriangles,
  };
  meshHeights.set(mesh, result);
  return result;
}

/** Barycentric height of the containing triangle; the nearest one absorbs edge rounding. */
function meshHeight(mesh: MeshHeights, u: number, v: number): number {
  const x = Math.min(mesh.cells - 1, Math.max(0, Math.floor(u * mesh.cells)));
  const y = Math.min(mesh.cells - 1, Math.max(0, Math.floor(v * mesh.cells)));
  const cell = y * mesh.cells + x;
  let best = Number.NEGATIVE_INFINITY;
  let result = Number.NaN;
  for (let index = mesh.cellStarts[cell]; index < mesh.cellStarts[cell + 1]; index++) {
    const triangle = mesh.cellTriangles[index] * 3;
    const a = mesh.triangles[triangle];
    const b = mesh.triangles[triangle + 1];
    const c = mesh.triangles[triangle + 2];
    const ux = mesh.u[a];
    const vy = mesh.v[a];
    const e1x = mesh.u[b] - ux;
    const e1y = mesh.v[b] - vy;
    const e2x = mesh.u[c] - ux;
    const e2y = mesh.v[c] - vy;
    const determinant = e1x * e2y - e2x * e1y;
    if (determinant === 0)
      continue;
    const px = u - ux;
    const py = v - vy;
    const wb = (px * e2y - e2x * py) / determinant;
    const wc = (e1x * py - px * e1y) / determinant;
    const wa = 1 - wb - wc;
    const inside = Math.min(wa, wb, wc);
    if (inside > best) {
      best = inside;
      result = wa * mesh.height[a] + wb * mesh.height[b] + wc * mesh.height[c];
      if (inside >= 0)
        break;
    }
  }
  if (Number.isNaN(result))
    throw new TypeError('cesium-vector-tileset: a Cesium terrain mesh has no triangle covering a sampled position');
  return result;
}

const QUADRANT_SOUTHWEST = 1;
const QUADRANT_SOUTHEAST = 2;
const QUADRANT_NORTHWEST = 4;
const QUADRANT_NORTHEAST = 8;

function quadrantOf(tile: TerrainTile, longitude: number, latitude: number): number {
  const { west, east, south, north } = tile.rectangle;
  const eastHalf = longitude >= (west + east) * 0.5;
  const northHalf = latitude >= (south + north) * 0.5;
  return northHalf
    ? eastHalf ? QUADRANT_NORTHEAST : QUADRANT_NORTHWEST
    : eastHalf ? QUADRANT_SOUTHEAST : QUADRANT_SOUTHWEST;
}

function childOf(tile: TerrainTile, quadrant: number): TerrainTile | undefined {
  switch (quadrant) {
    case QUADRANT_SOUTHWEST: return tile._southwestChild;
    case QUADRANT_SOUTHEAST: return tile._southeastChild;
    case QUADRANT_NORTHWEST: return tile._northwestChild;
    default: return tile._northeastChild;
  }
}

/**
 * The drawn terrain tiles a set of samples came from. It becomes stale when
 * one of those tiles draws a different mesh (loaded data replacing a fill or
 * an upsampled parent) or a child under a sampled position starts drawing,
 * i.e. exactly when re-sampling would return finer heights. A tile that is
 * unloaded keeps the earlier, finer heights instead of coarsening them.
 */
export class TerrainSampleSources {
  private readonly _tiles = new Map<TerrainTile, { mesh: TerrainMesh | undefined; quadrants: number }>();

  /** @internal */
  record(tile: TerrainTile, mesh: TerrainMesh | undefined, quadrant: number): void {
    const source = this._tiles.get(tile);
    if (source)
      source.quadrants |= quadrant;
    else this._tiles.set(tile, { mesh, quadrants: quadrant });
  }

  get refined(): boolean {
    for (const [tile, source] of this._tiles) {
      const mesh = tile.data?.renderedMesh;
      if (mesh && mesh !== source.mesh)
        return true;
      for (let quadrant = QUADRANT_SOUTHWEST; quadrant <= QUADRANT_NORTHEAST; quadrant <<= 1) {
        if ((source.quadrants & quadrant) && childOf(tile, quadrant)?.data?.renderedMesh)
          return true;
      }
    }
    return false;
  }
}

/**
 * Terrain heights at geographic positions, in the scene's terrain as drawn
 * this frame. Heights are raw metres above the ellipsoid; `exaggerate`
 * applies the scene's vertical exaggeration the way Cesium's terrain shader
 * does, so callers combine it with their own unexaggerated offsets.
 */
export class TerrainHeights {
  private _scene: TerrainScene | undefined;

  /** The scene whose globe is sampled; undefined or an ellipsoid globe samples nothing. */
  observe(scene: TerrainScene | undefined): void {
    this._scene = scene;
  }

  /** Whether terrain other than the bare ellipsoid is drawn. */
  get enabled(): boolean {
    const globe = this._scene?.globe;
    return !!globe && globe.show !== false && !!globe.terrainProvider && !(globe.terrainProvider instanceof EllipsoidTerrainProvider);
  }

  /** Cesium `VerticalExaggeration.getHeight` with the scene's current values. */
  exaggerate(height: number): number {
    const scale = this._scene?.verticalExaggeration ?? 1;
    if (scale === 1)
      return height;
    const relative = this._scene?.verticalExaggerationRelativeHeight ?? 0;
    return (height - relative) * scale + relative;
  }

  /** Changes whenever `exaggerate` would return different heights. */
  get exaggerationKey(): string {
    return `${this._scene?.verticalExaggeration ?? 1}/${this._scene?.verticalExaggerationRelativeHeight ?? 0}`;
  }

  /**
   * Raw terrain height at a position in radians, from the finest tile that
   * draws a mesh there (the same descent as `Globe.getHeight`). Positions no
   * drawn tile covers yet read 0, MapLibre's elevation for a missing DEM
   * tile; `sources` records the tiles so a later refinement can be detected.
   */
  sample(longitude: number, latitude: number, sources: TerrainSampleSources): number {
    const roots = this._scene?.globe?._surface._levelZeroTiles;
    if (!roots || !this.enabled)
      return 0;
    const root = roots.find(tile => longitude >= tile.rectangle.west && longitude <= tile.rectangle.east
      && latitude >= tile.rectangle.south && latitude <= tile.rectangle.north);
    if (!root)
      return 0;
    let drawn: TerrainTile | undefined;
    let drawnQuadrant = 0;
    for (let tile: TerrainTile | undefined = root; tile;) {
      const quadrant = quadrantOf(tile, longitude, latitude);
      if (tile.data?.renderedMesh) {
        drawn = tile;
        drawnQuadrant = quadrant;
      }
      tile = childOf(tile, quadrant);
    }
    if (!drawn) {
      // Nothing draws here yet: the root's first mesh refines this sample.
      sources.record(root, undefined, 0);
      return 0;
    }
    const mesh = drawn.data!.renderedMesh!;
    sources.record(drawn, mesh, drawnQuadrant);
    const { west, east, south, north } = drawn.rectangle;
    return meshHeight(heightsOf(mesh), (longitude - west) / (east - west), (latitude - south) / (north - south));
  }
}
