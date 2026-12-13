import type { NativeTexture } from '../../cesium-internals';
import type { RenderFrameState } from './render-frame';
import type { TerrainHeights, TerrainMesh, TerrainTile } from './terrain-height';
import { Cartesian2, PixelDatatype, PixelFormat } from 'cesium';
import { ContextLimits, Sampler, Texture } from '../../cesium-internals';
import { terrainGrid } from './terrain-height';

const MAX_SIZE = 129;
const GRID = 32;
const GRID_ROWS = GRID * GRID / 8;

interface Page {
  tile: TerrainTile;
  mesh: TerrainMesh;
  slot: number;
  minimum: number;
  maximum: number;
}

// A preorder tree with skip links. Each row contains a geographic rectangle
// and either an atlas origin or the index after the subtree. No per-feature
// CPU lookup, no linear scan through all terrain tiles in the vertex shader.
function directory(pages: Page[], columns: number, size: number): Float32Array {
  const nodes = pages.length * 2 - 1;
  const rows = nodes + GRID_ROWS <= ContextLimits.maximumTextureSize
    ? nodes + GRID_ROWS
    : nodes;
  const data = new Float32Array(rows * 8);
  let next = 0;
  function visit(group: Page[]): void {
    const index = next++ * 8;
    let west = Infinity;
    let south = Infinity;
    let east = -Infinity;
    let north = -Infinity;
    for (const { tile: { rectangle: r } } of group) {
      west = Math.min(west, r.west);
      south = Math.min(south, r.south);
      east = Math.max(east, r.east);
      north = Math.max(north, r.north);
    }
    data.set([west, south, east, north], index);
    if (group.length === 1) {
      const slot = group[0].slot;
      data[index + 4] = (slot % columns) * size;
      data[index + 5] = Math.floor(slot / columns) * size;
    }
    else {
      const axis = east - west > north - south
        ? 'west'
        : 'south';
      group.sort((a, b) => a.tile.rectangle[axis] - b.tile.rectangle[axis]);
      const middle = group.length >>> 1;
      visit(group.slice(0, middle));
      visit(group.slice(middle));
      data[index + 4] = -1;
    }
    data[index + 6] = next;
  }
  visit(pages);
  // Pack a geographic page hint grid in the tail of the same texture.
  // The shader checks exact bounds before using a hint. Cells spanning
  // multiple levels, holes or page seams can still walk the original tree.
  if (rows > nodes) {
    const sx = GRID / (data[2] - data[0]);
    const sy = GRID / (data[3] - data[1]);
    for (let k = 0; k < nodes * 8; k += 8) {
      if (data[k + 4] < 0)
        continue;
      const x0 = Math.round((data[k] - data[0]) * sx);
      const x1 = Math.round((data[k + 2] - data[0]) * sx);
      const y0 = Math.round((data[k + 1] - data[1]) * sy);
      const y1 = Math.round((data[k + 3] - data[1]) * sy);
      for (let y = y0; y < y1; y++) {
        const start = nodes * 8 + y * GRID;
        data.fill(k / 8, start + x0, start + x1);
      }
    }
  }
  return data;
}

export class TerrainAtlas {
  private readonly _pages = new Map<TerrainTile, Page>();
  private readonly _free: number[] = [];
  private readonly _scale = new Cartesian2();
  private _size = 0;
  private _grid = new Float32Array(0);
  private _columns = 0;
  private _texture?: NativeTexture;
  private _directory?: NativeTexture;
  private _default?: object;
  private _uniformState?: { globeDepthTexture?: object };
  private _count = 0;
  minimum = 0;
  maximum = 0;
  extent = 0;

  readonly uniforms = {
    // Cesium replaces the depth copy for each frustum, including picks.
    u_cvtDepth: () => this._uniformState?.globeDepthTexture ?? this._default,
    u_cvtReadDepth: () => this._count > 0 && !!this._uniformState?.globeDepthTexture,
    u_cvtTerrain: () => this._texture ?? this._default,
    u_cvtTiles: () => this._directory ?? this._default,
    u_cvtNodes: () => this._count,
    u_cvtExtent: () => this.extent,
    u_cvtCells: () => this._size - 1,
    u_cvtScale: () => this._scale,
  };

  get memoryBytes(): number {
    return (this._texture?.sizeInBytes ?? 0) + (this._directory?.sizeInBytes ?? 0);
  }

  update(frame: RenderFrameState, terrain?: TerrainHeights): void {
    const context = frame.context as { defaultTexture?: object; floatingPointTexture?: boolean; uniformState?: { globeDepthTexture?: object } } | undefined;
    this._default = context?.defaultTexture;
    this._uniformState = context?.uniformState;
    const tiles = terrain?.enabled ? frame.camera._scene?.globe?._surface._tilesToRender : undefined;
    if (!tiles?.length || !context?.floatingPointTexture || !terrain) {
      this.destroy();
      return;
    }
    // Cesium can reorder the same quadtree tiles on every camera change.
    // Check mesh identity before allocating a working set or rebuilding pages.
    const scale = terrain.exaggerate(1) - terrain.exaggerate(0);
    const offset = terrain.exaggerate(0);
    if (this._pages.size === tiles.length && scale === this._scale.x && offset === this._scale.y
      && (tiles as readonly TerrainTile[]).every((tile) => {
        const page = this._pages.get(tile);
        return page && page.mesh === tile.data?.renderedMesh;
      })) {
      return;
    }
    const visible = new Set<TerrainTile>();
    let size = this._size || 33;
    for (const tile of tiles as readonly TerrainTile[]) {
      const mesh = tile.data?.renderedMesh;
      if (mesh) {
        visible.add(tile);
        size = Math.min(MAX_SIZE, Math.max(size, mesh.northIndicesWestToEast.length, mesh.westIndicesSouthToNorth.length, Math.ceil(Math.sqrt(mesh.indexCountWithoutSkirts / 6)) + 1));
      }
    }
    if (!visible.size) {
      this.destroy();
      return;
    }
    const limit = ContextLimits.maximumTextureSize;
    if (visible.size * 2 - 1 > limit || visible.size > Math.floor(limit / size) ** 2)
      throw new RangeError('Visible terrain exceeds the GPU height atlas capacity');
    if (visible.size > this._columns ** 2 || size > this._size) {
      this.destroy();
      this._size = size;
      this._grid = new Float32Array(size * size);
      this._columns = Math.min(Math.floor(limit / size), Math.ceil(Math.sqrt(visible.size * 1.5)));
      const width = this._columns * size;
      this._texture = new Texture({
        context,
        width,
        height: width,
        pixelFormat: PixelFormat.RED,
        pixelDatatype: PixelDatatype.FLOAT,
        sampler: Sampler.NEAREST,
        flipY: false,
      });
      for (let i = this._columns ** 2 - 1; i >= 0; i--) this._free.push(i);
    }
    let changed = false;
    for (const [tile, page] of this._pages) {
      if (!visible.has(tile)) {
        this._pages.delete(tile);
        this._free.push(page.slot);
        changed = true;
      }
    }
    this._scale.x = scale;
    this._scale.y = offset;
    this.minimum = this.maximum = 0;
    for (const tile of visible) {
      const mesh = tile.data!.renderedMesh!;
      let page = this._pages.get(tile);
      if (page?.mesh !== mesh) {
        if (!page)
          changed = true;
        const slot = page?.slot ?? this._free.pop()!;
        terrainGrid(tile, mesh, size, this._grid);
        let minimum = Infinity;
        let maximum = -Infinity;
        for (let i = 0; i < this._grid.length; i++) {
          minimum = Math.min(minimum, this._grid[i]);
          maximum = Math.max(maximum, this._grid[i]);
        }
        this._texture!.copyFrom({
          source: { width: size, height: size, arrayBufferView: this._grid },
          xOffset: (slot % this._columns) * size,
          yOffset: Math.floor(slot / this._columns) * size,
        });
        page = { tile, mesh, slot, minimum, maximum };
        this._pages.set(tile, page);
      }
      // Uncovered vertices remain on the ellipsoid, so include zero.
      const low = page.minimum * scale + offset;
      const high = page.maximum * scale + offset;
      this.minimum = Math.min(this.minimum, low, high);
      this.maximum = Math.max(this.maximum, low, high);
    }
    this.extent = Math.max(-this.minimum, this.maximum);
    if (changed) {
      this._count = visible.size * 2 - 1;
      const data = directory([
        ...this._pages.values(),
      ], this._columns, size);
      const source = { width: 2, height: data.length / 8, arrayBufferView: data };
      if (!this._directory || this._directory.height < source.height) {
        this._directory?.destroy();
        this._directory = new Texture({
          context,
          width: 2,
          height: Math.min(limit, 2 * this._columns ** 2 + GRID_ROWS),
          pixelFormat: PixelFormat.RGBA,
          pixelDatatype: PixelDatatype.FLOAT,
          sampler: Sampler.NEAREST,
          flipY: false,
        });
      }
      this._directory.copyFrom({ source });
    }
  }

  destroy(): void {
    if (!this._texture && !this._directory)
      return;
    this._texture?.destroy();
    this._directory?.destroy();
    this._texture = undefined;
    this._directory = undefined;
    this._pages.clear();
    this._free.length = 0;
    this._size = this._columns = this._count = this.extent = this.minimum = this.maximum = 0;
  }
}

export const TERRAIN_VERTEX = `
// Reduced sampler precision can collapse adjacent geographic tile bounds.
uniform highp sampler2D u_cvtTerrain;
uniform highp sampler2D u_cvtTiles;
uniform int u_cvtNodes;
uniform int u_cvtCells;
// Consecutive samples of a line join usually share a single terrain page.
vec4 cvt_rect = vec4(1.0,1.0,-1.0,-1.0);
ivec2 cvt_origin;
bool cvt_locate(vec2 p) {
    if (all(greaterThanEqual(p,cvt_rect.xy)) && all(lessThanEqual(p,cvt_rect.zw))) return true;

    if (u_cvtNodes > 1 && textureSize(u_cvtTiles, 0).y >= u_cvtNodes + ${GRID_ROWS}) {
        vec4 bounds = texelFetch(u_cvtTiles, ivec2(0), 0);
        if (any(lessThan(p,bounds.xy)) || any(greaterThan(p,bounds.zw))) return false;
        ivec2 cell = ivec2(clamp((p-bounds.xy)/(bounds.zw-bounds.xy)*${GRID}.0, 0.0, ${GRID - 1}.0));
        int key = cell.x + ${GRID} * cell.y;
        int page = int(texelFetch(u_cvtTiles, ivec2((key >> 2) & 1, u_cvtNodes + (key >> 3)), 0)[key & 3]);
        vec4 r = texelFetch(u_cvtTiles, ivec2(0,page), 0);
        if (page > 0 && all(greaterThan(p,r.xy)) && all(lessThan(p,r.zw))) {
            cvt_rect = r;
            cvt_origin = ivec2(texelFetch(u_cvtTiles, ivec2(1,page), 0).xy);
            return true;
        }
    }
    int i = 0;
    while (i < u_cvtNodes) {
        vec4 r = texelFetch(u_cvtTiles, ivec2(0,i), 0);
        vec3 entry = texelFetch(u_cvtTiles, ivec2(1,i), 0).xyz;
        if (any(lessThan(p,r.xy)) || any(greaterThan(p,r.zw))) {
            i = int(entry.z);
        } else if (entry.x < 0.0) {
            ++i;
        } else {
            cvt_rect = r;
            cvt_origin = ivec2(entry.xy);
            return true;
        }
    }
    return false;
}
uniform vec2 u_cvtScale;
vec3 cvt_terrainOffset(vec3 position) {
    if (u_cvtNodes == 0 || czm_sceneMode != czm_sceneMode3D) return vec3(0.0);
    vec3 n = normalize(position * czm_ellipsoidInverseRadii * czm_ellipsoidInverseRadii);
    vec2 p = vec2(atan(n.y,n.x), atan(n.z,length(n.xy)));
    if (!cvt_locate(p)) return vec3(0.0);
    vec2 uv = (p-cvt_rect.xy)/(cvt_rect.zw-cvt_rect.xy) * float(u_cvtCells);
    ivec2 cell = min(ivec2(uv),ivec2(u_cvtCells-1));
    vec2 f = uv-vec2(cell);
    ivec2 origin = cvt_origin+cell;
    float sw = texelFetch(u_cvtTerrain,origin,0).r;
    float ne = texelFetch(u_cvtTerrain,origin+ivec2(1),0).r;
    float corner = texelFetch(u_cvtTerrain,origin+(f.x>f.y?ivec2(1,0):ivec2(0,1)),0).r;
    float h = (1.0-max(f.x,f.y))*sw+min(f.x,f.y)*ne+abs(f.x-f.y)*corner;
    return n * (h*u_cvtScale.x+u_cvtScale.y);
 }
`;

// The globe copy has one resolved depth per pixel. On an MSAA target
// the original samples can be closer by a pixel's depth slope. Limit the
// correction at silhouettes, where neighbouring pixels can be unrelated.
export const GLOBE_SURFACE_DEPTH = `
float cvt_groundDepth(float depth)
{
#if defined(LOG_DEPTH) || defined(LOG_DEPTH_READ_ONLY)
    float limit = log2(1.02) * czm_oneOverLog2FarDepthFromNearPlusOne;
#else
    float limit = (1.0 - depth) * 0.02;
#endif
    return max(0.0, depth - min(2.0 * fwidth(depth), limit) - 2.0 * czm_epsilon7);
}
`;

// Later style layers can intentionally ignore building depth. They still
// respect the globe copy made before opaque vector commands are submitted.
// Keep a small depth band for interpolation between sampled terrain vertices.
export const TERRAIN_FRAGMENT = `
${GLOBE_SURFACE_DEPTH}
uniform highp sampler2D u_cvtDepth;
uniform bool u_cvtReadDepth;
void cvt_surfaceDepth()
{
#ifdef LOG_DEPTH
    czm_writeLogDepth();
#else
    gl_FragDepth = gl_FragCoord.z;
#endif
    if (!u_cvtReadDepth) return;
    float ground = czm_unpackDepth(texelFetch(u_cvtDepth, ivec2(gl_FragCoord.xy), 0));
    float resolved = cvt_groundDepth(ground);
#ifdef LOG_DEPTH
    // Log depth is linear in log2(view distance - near + 1). Avoid
    // unprojecting two positions for every fragment of a perspective view.
    float surfaceDistance = exp2(ground * czm_log2FarDepthFromNearPlusOne) - 1.0 + czm_currentFrustum.x;
    float fragmentDistance = 1.0 / gl_FragCoord.w;
#else
    vec4 surface = czm_windowToEyeCoordinates(gl_FragCoord.xy, ground);
    vec4 eye = czm_windowToEyeCoordinates(gl_FragCoord);
    float surfaceDistance = -surface.z / surface.w;
    float fragmentDistance = -eye.z / eye.w;
#endif
    // Keep the same relative tolerance in the color and narrow pick
    // frusta. Screen derivatives can reject visible roads on steep slopes.
    float band = 0.06 * surfaceDistance;
    if (ground <= 0.0 || ground >= 1.0 || fragmentDistance > surfaceDistance + band) discard;
    gl_FragDepth = min(gl_FragDepth, resolved);
}
`;
