import type { Rectangle } from 'cesium';
import { Cartesian2, EllipsoidTerrainProvider, HeightmapTerrainData } from 'cesium';

/**
 * Cesium's rendered terrain, read through private instance fields because
 * Cesium has no public per-point height query that matches the drawn mesh
 * without a ray cast (`Globe.getHeight`) or a time-sliced update
 * (`Scene.updateHeight`). The fields mirror what `Globe.getHeight` itself
 * walks in @cesium/engine 26.7: `_surface._levelZeroTiles`, the quadtree's raw child
 * fields, and `GlobeSurfaceTile.renderedMesh` (the loaded or fill mesh that
 * is actually drawn). Re-check them when upgrading Cesium.
 */
interface TerrainEncoding {
  decodeHeight: (vertices: ArrayLike<number>, index: number) => number;
  decodeTextureCoordinates: (vertices: ArrayLike<number>, index: number, result: Cartesian2) => Cartesian2;
}
export interface TerrainMesh {
  readonly vertices: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  readonly indexCountWithoutSkirts: number;
  readonly encoding: TerrainEncoding;
  readonly northIndicesWestToEast: ArrayLike<number>;
  readonly westIndicesSouthToNorth: ArrayLike<number>;
}
export interface TerrainTile {
  readonly rectangle: Rectangle;
  readonly data?: { readonly renderedMesh?: TerrainMesh; readonly terrainData?: object };
  readonly _southwestChild?: TerrainTile;
  readonly _southeastChild?: TerrainTile;
  readonly _northwestChild?: TerrainTile;
  readonly _northeastChild?: TerrainTile;
}
export interface TerrainGlobe {
  show?: boolean;
  terrainProvider?: object;
  _surface: { _levelZeroTiles?: readonly TerrainTile[]; _tilesToRender?: readonly TerrainTile[] };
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

// HeightmapTerrainData.createMesh emits a row-major grid. Locate the
// enclosing cell directly instead of indexing all 131,072 triangles of an
// ArcGIS tile on the first label. Read the actual encoded UVs: Web Mercator
// rows are not evenly spaced in latitude, and quantization also shifts them.
function heightmapHeight(mesh: TerrainMesh, u: number, v: number): number {
  const { vertices, encoding } = mesh;
  const width = mesh.northIndicesWestToEast.length;
  let west = 0;
  let east = width - 1;
  while (east - west > 1) {
    const mid = (west + east) >>> 1;
    if (encoding.decodeTextureCoordinates(vertices, mid, scratchCoordinates).x <= u)
      west = mid;
    else east = mid;
  }
  let north = 0;
  let south = mesh.westIndicesSouthToNorth.length - 1;
  while (south - north > 1) {
    const mid = (north + south) >>> 1;
    if (encoding.decodeTextureCoordinates(vertices, mid * width, scratchCoordinates).y >= v)
      north = mid;
    else south = mid;
  }
  const sw = south * width + west;
  const ne = north * width + east;
  const { x: u0, y: v0 } = encoding.decodeTextureCoordinates(vertices, sw, scratchCoordinates);
  const { x: u1, y: v1 } = encoding.decodeTextureCoordinates(vertices, ne, scratchCoordinates);
  if (u1 === u0 || v1 === v0)
    return meshHeight(heightsOf(mesh), u, v);
  const x = (u - u0) / (u1 - u0);
  const y = (v - v0) / (v1 - v0);
  // Cesium's regular grid splits each cell on its SW–NE diagonal.
  const a = encoding.decodeHeight(vertices, sw);
  const b = encoding.decodeHeight(vertices, ne);
  return (1 - Math.max(x, y)) * a + Math.min(x, y) * b
    + Math.abs(x - y) * encoding.decodeHeight(vertices, x > y
      ? sw + 1
      : ne - 1);
}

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

// Match Globe.getHeight's SW, SE, NW, NE boundary order. Web Mercator
// bisects projected Y, not latitude. Never instantiate children just to query.
function contains(tile: TerrainTile, longitude: number, latitude: number): boolean {
  const { west, east, south, north } = tile.rectangle;
  return latitude >= south && latitude <= north && (east < west
    ? longitude >= west || longitude <= east
    : longitude >= west && longitude <= east);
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

/** Use the same terrain predicate for atlas updates and shader selection. */
export function hasTerrain(globe: TerrainGlobe | undefined): boolean {
  return !!globe && globe.show !== false && !!globe.terrainProvider && !(globe.terrainProvider instanceof EllipsoidTerrainProvider);
}

/**
 * Terrain heights at geographic positions, in the scene's terrain as drawn
 * this frame. Heights are raw metres above the ellipsoid; `exaggerate`
 * applies the scene's vertical exaggeration the way Cesium's terrain shader
 * does, so callers combine it with their own unexaggerated offsets.
 */
export class TerrainHeights {
  private _scene: TerrainScene | undefined;
  private _provider?: object;
  private _roots?: readonly TerrainTile[];
  private _revision = 0;

  /** The scene whose globe is sampled; undefined or an ellipsoid globe samples nothing. */
  observe(scene: TerrainScene | undefined): void {
    this._scene = scene;
    const globe = scene?.globe;
    const roots = globe?._surface._levelZeroTiles;
    if (this._provider !== globe?.terrainProvider || this._roots !== roots) {
      this._provider = globe?.terrainProvider;
      this._roots = roots;
      this._revision++;
    }
  }

  /** Whether terrain other than the bare ellipsoid is drawn. */
  get enabled(): boolean {
    return hasTerrain(this._scene?.globe);
  }

  /** Cesium `VerticalExaggeration.getHeight` with the scene's current values. */
  exaggerate(height: number): number {
    const scale = this._scene?.verticalExaggeration ?? 1;
    if (scale === 1)
      return height;
    const relative = this._scene?.verticalExaggerationRelativeHeight ?? 0;
    return (height - relative) * scale + relative;
  }

  /** Invalidate old samples when the globe replaces its provider or root tree, even before a mesh is available. */
  get exaggerationKey(): string {
    return `${this._revision}/${this._scene?.verticalExaggeration ?? 1}/${this._scene?.verticalExaggerationRelativeHeight ?? 0}`;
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
    const root = roots.find(tile => contains(tile, longitude, latitude));
    if (!root)
      return 0;
    let drawn: TerrainTile | undefined;
    let tile: TerrainTile = root;
    for (;;) {
      if (tile.data?.renderedMesh)
        drawn = tile;
      let child: TerrainTile | undefined;
      let missing = 0;
      for (let q = QUADRANT_SOUTHWEST; q <= QUADRANT_NORTHEAST; q <<= 1) {
        const candidate = childOf(tile, q);
        if (!candidate) {
          missing |= q;
        }
        else if (contains(candidate, longitude, latitude)) {
          child = candidate;
          break;
        }
      }
      if (!child) {
        // Before subdivision the split is unknown. Watch only absent children;
        // once allocated, unrelated siblings cannot invalidate the sample again.
        sources.record(tile, tile.data?.renderedMesh, missing);
        break;
      }
      // A chain of empty descendants can acquire an intermediate mesh
      // before the deepest child is loaded.
      if (!tile.data?.renderedMesh)
        sources.record(tile, undefined, 0);
      tile = child;
    }
    if (!drawn)
      return 0;
    if (drawn !== tile)
      sources.record(drawn, drawn.data?.renderedMesh, 0);
    const mesh = drawn.data!.renderedMesh!;
    const { west, east, south, north } = drawn.rectangle;
    const u = east < west
      ? ((longitude - west + 2 * Math.PI) % (2 * Math.PI)) / (east - west + 2 * Math.PI)
      : (longitude - west) / (east - west);
    const v = (latitude - south) / (north - south);
    const data = drawn.data?.terrainData;
    // A fill mesh can be displayed while the real heightmap is loading.
    if (data instanceof HeightmapTerrainData && (data as HeightmapTerrainData & { _mesh?: TerrainMesh })._mesh === mesh)
      return heightmapHeight(mesh, u, v);
    return meshHeight(heightsOf(mesh), u, v);
  }
}

// Sample once per rendered mesh. Decode each grid axis once, including
// irregular latitude spacing in Web Mercator and quantized UVs.
export function terrainGrid(tile: TerrainTile, mesh: TerrainMesh, size: number, output: Float32Array): void {
  const data = tile.data?.terrainData;
  if (!(data instanceof HeightmapTerrainData) || (data as HeightmapTerrainData & { _mesh?: TerrainMesh })._mesh !== mesh) {
    const heights = heightsOf(mesh);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++)
        output[y * size + x] = meshHeight(heights, x / (size - 1), y / (size - 1));
    }
    return;
  }
  const { vertices, encoding } = mesh;
  const width = mesh.northIndicesWestToEast.length;
  const rows = mesh.westIndicesSouthToNorth.length;
  const columns = new Int32Array(size);
  const fractions = new Float32Array(size);
  let column = 0;
  const u = (i: number) => encoding.decodeTextureCoordinates(vertices, i, scratchCoordinates).x;
  const v = (i: number) => encoding.decodeTextureCoordinates(vertices, i * width, scratchCoordinates).y;
  for (let x = 0; x < size; x++) {
    const t = x / (size - 1);
    while (column < width - 2 && u(column + 1) <= t) column++;
    columns[x] = column;
    fractions[x] = (t - u(column)) / (u(column + 1) - u(column));
  }
  let row = rows - 1;
  for (let y = 0; y < size; y++) {
    const t = y / (size - 1);
    while (row > 1 && v(row - 1) <= t) row--;
    const fy = (t - v(row)) / (v(row - 1) - v(row));
    for (let x = 0; x < size; x++) {
      const fx = fractions[x];
      const sw = row * width + columns[x];
      const ne = sw - width + 1;
      output[y * size + x] = (1 - Math.max(fx, fy)) * encoding.decodeHeight(vertices, sw)
        + Math.min(fx, fy) * encoding.decodeHeight(vertices, ne)
        + Math.abs(fx - fy) * encoding.decodeHeight(vertices, fx > fy
          ? sw + 1
          : ne - 1);
    }
  }
}
