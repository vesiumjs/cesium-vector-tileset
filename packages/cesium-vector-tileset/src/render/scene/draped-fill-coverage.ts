import type { TerrainTile } from './draped-surface-pass';
import type { RenderFrameState } from './render-frame';
import type { TerrainMesh } from './terrain-height';
import { Cartesian2, Cartesian3, Cartesian4, Ellipsoid, HeightmapTerrainData, Matrix4, OrientedBoundingBox, Rectangle, SceneMode } from 'cesium';

const scratchBox = new OrientedBoundingBox();
const scratchPatch = new Rectangle();
const scratchIntersection = new Rectangle();

// VectorPipeline.packPolygonRings already clipped these UVs to the lookup
// rectangle. A sparse fill (e.g. a lake) should shade only its own extent,
// even when its source tile straddles the camera.
export function fillCoverage(rectangle: Rectangle, rings?: readonly Float64Array[]) {
  if (!rings?.length)
    throw new Error('Cesium polygon lookup is missing its clipped rings');
  let west = 1;
  let east = 0;
  let south = 1;
  let north = 0;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i += 2) {
      west = Math.min(west, ring[i]);
      east = Math.max(east, ring[i]);
      south = Math.min(south, ring[i + 1]);
      north = Math.max(north, ring[i + 1]);
    }
  }
  // Native clips rings with a small margin outside the tile. Only UVs in
  // [0, 1] reach vectorPolygonRender, including across the date line.
  return {
    rectangle: Rectangle.subsection(rectangle, Math.max(0, west), Math.max(0, south), Math.min(1, east), Math.min(1, north)),
    revision: -1,
    local: undefined as LocalProjection | undefined,
    boxes: new Map<TerrainTile, FillBox>(),
  };
}

interface FillBox {
  region: FillRegion;
  overlap: Rectangle;
  corners: Cartesian3[];
}

// For all corners of the local boxes, |point - center| <= radius on
// each world axis. Bound each change in homogeneous x, y and w by
// evaluating the changed matrix row at the center plus its L1 norm
// times radius. This includes translation and projection changes.
class LocalProjection {
  readonly matrix = new Matrix4();
  readonly clip = new Cartesian4();
  readonly center = new Cartesian3();
  radius = 0;
  tolerance = 0;
  readonly parts: Cartesian3[][] = [];

  // Only a large visible fill needs the more precise patch intersections.
  // Keep a flat list so reprojection never rescans the tile hierarchy.
  constructor(boxes: Iterable<FillBox>) {
    for (const { region, overlap, corners } of boxes) {
      const start = this.parts.length;
      if (region.patches) {
        for (const patch of region.patches) {
          const part = Rectangle.intersection(overlap, patch.rectangle, scratchPatch);
          if (part) {
            OrientedBoundingBox.fromRectangle(part, patch.minimum, patch.maximum, Ellipsoid.WGS84, scratchBox);
            this.parts.push(OrientedBoundingBox.computeCorners(scratchBox));
          }
        }
      }
      if (start === this.parts.length)
        this.parts.push(corners);
    }
    Cartesian3.clone(this.parts[0][0], this.center);
    for (const part of this.parts) {
      for (const point of part) {
        this.radius = Math.max(this.radius, Math.abs(point.x - this.center.x), Math.abs(point.y - this.center.y), Math.abs(point.z - this.center.z));
      }
    }
  }

  contains(projection: Matrix4): boolean {
    if (!this.tolerance)
      return false;
    const { center, matrix } = this;
    for (let i = 0; i < 4; i++) {
      if (i === 2)
        continue;
      const x = projection[i] - matrix[i];
      const y = projection[i + 4] - matrix[i + 4];
      const z = projection[i + 8] - matrix[i + 8];
      const shift = x * center.x + y * center.y + z * center.z + (projection[i + 12] - matrix[i + 12]);
      if (Math.abs(shift) + this.radius * (Math.abs(x) + Math.abs(y) + Math.abs(z)) > this.tolerance)
        return false;
    }
    return true;
  }
}

interface HeightPatch {
  rectangle: Rectangle;
  minimum: number;
  maximum: number;
}

interface FillRegion {
  minimumHeight: number;
  maximumHeight: number;
  mesh?: TerrainMesh;
  patches?: HeightPatch[];
}

const heightPatches = new WeakMap<TerrainMesh, HeightPatch[]>();

// A close heightmap can span an entire valley and its surrounding peaks.
// Bound contiguous blocks of actual triangles, not the coarser samples in
// the height atlas. Blocks share the last row and column with their next
// neighbour. Use the encoded UVs since Mercator rows are not equidistant.
function heightmapPatches(tile: TerrainTile, mesh: TerrainMesh, skirt: number): HeightPatch[] {
  const { vertices, encoding } = mesh;
  const size = mesh.northIndicesWestToEast.length;
  const step = Math.ceil((size - 1) / 6);
  const patches: HeightPatch[] = [];
  const uv = new Cartesian2();
  for (let row = 0; row < size - 1; row += step) {
    const end = Math.min(size - 1, row + step);
    for (let col = 0; col < size - 1; col += step) {
      const last = Math.min(size - 1, col + step);
      let minimum = Infinity;
      let maximum = -Infinity;
      for (let i = row; i <= end; i++) {
        for (let j = col; j <= last; j++) {
          const height = encoding.decodeHeight(vertices, i * size + j);
          minimum = Math.min(minimum, height);
          maximum = Math.max(maximum, height);
        }
      }
      const { x: west, y: north } = encoding.decodeTextureCoordinates(vertices, row * size + col, uv);
      const { x: east, y: south } = encoding.decodeTextureCoordinates(vertices, end * size + last, uv);
      const rectangle = Rectangle.subsection(tile.rectangle, west, south, east, north);
      // Keep the seam, quantized UVs and displacement of the skirts
      // inside the patch. Heights are in metres, angles in radians.
      rectangle.west -= 0.00001;
      rectangle.east += 0.00001;
      rectangle.south -= 0.000005;
      rectangle.north += 0.000005;
      if (!col || !row || last === size - 1 || end === size - 1)
        minimum -= skirt;
      patches.push({ rectangle, minimum: minimum - 16, maximum: maximum + 16 });
    }
  }
  heightPatches.set(mesh, patches);
  return patches;
}

function extendClip(clip: Cartesian4, corners: Cartesian3[], projection: Matrix4, tolerance = 0): void {
  // For any screen coordinate u in [-1,1], x - u*w can change by
  // at most twice the tolerance. The same holds for y - v*w.
  const pad = 2 * tolerance;
  let left = 1;
  let right = -1;
  let bottom = 1;
  let top = -1;
  let crossing = false;
  let outside = 15;
  for (const corner of corners) {
    // Only the two screen axes and homogeneous divisor are needed.
    const x = projection[0] * corner.x + projection[4] * corner.y + projection[8] * corner.z + projection[12];
    const y = projection[1] * corner.x + projection[5] * corner.y + projection[9] * corner.z + projection[13];
    const w = projection[3] * corner.x + projection[7] * corner.y + projection[11] * corner.z + projection[15];
    // Test the four homogeneous side planes even behind the eye.
    if (x >= -w - pad)
      outside &= ~1;
    if (x <= w + pad)
      outside &= ~2;
    if (y >= -w - pad)
      outside &= ~4;
    if (y <= w + pad)
      outside &= ~8;
    if (w <= tolerance) {
      crossing = true;
      continue;
    }
    left = Math.min(left, (x - pad) / w);
    right = Math.max(right, (x + pad) / w);
    bottom = Math.min(bottom, (y - pad) / w);
    top = Math.max(top, (y + pad) / w);
  }
  if (outside)
    return;
  if (crossing) {
    Cartesian4.fromElements(-1, -1, 1, 1, clip);
    return;
  }
  clip.x = Math.max(-1, Math.min(clip.x, left));
  clip.y = Math.max(-1, Math.min(clip.y, bottom));
  clip.z = Math.min(1, Math.max(clip.z, right));
  clip.w = Math.min(1, Math.max(clip.w, top));
}

/** Shared by all fill layers using the same Globe draw. */
export class DrapedTerrain {
  readonly regions = new Map<TerrainTile, FillRegion>();
  revision = 0;
  private _remainingBoxes = 0;
  private _ellipsoid = Ellipsoid.WGS84;

  clear(): void {
    if (this.regions.size) {
      this.regions.clear();
      this.revision++;
    }
  }

  update(frame: RenderFrameState, tiles: ReadonlySet<TerrainTile>, ellipsoid: Ellipsoid, canSubdivide: boolean): void {
    this._ellipsoid = ellipsoid;
    this._remainingBoxes = 192;
    // Reuse only regions belonging to the current draws. A replacement
    // mesh can have exactly the same extreme heights as its predecessor.
    const refine = frame.mode === SceneMode.SCENE3D && frame.camera._scene?.verticalExaggeration === 1
      && Ellipsoid.WGS84.equals(ellipsoid);
    const regions = this.regions;
    let updated = false;
    // At most one grid per scene per frame, after terrain loading.
    for (const owner of tiles) {
      const prior = regions.get(owner);
      const { minimumHeight, maximumHeight } = owner.data.tileBoundingRegion;
      const data = owner.data.terrainData as { _mesh?: TerrainMesh; _skirtHeight?: number } | undefined;
      const mesh = refine && data instanceof HeightmapTerrainData && owner.data.renderedMesh === data._mesh
        ? data._mesh
        : undefined;
      let patches = mesh && heightPatches.get(mesh);
      if (canSubdivide && mesh && !patches && data?._skirtHeight !== undefined) {
        const size = mesh.northIndicesWestToEast.length;
        const rectangle = owner.rectangle;
        // Restrict the angular and height margins to small regular grids
        // away from poles and the longitude discontinuity.
        if (size >= 33 && size <= 257 && size === mesh.westIndicesSouthToNorth.length
          && mesh.indexCountWithoutSkirts === 6 * (size - 1) ** 2
          && rectangle.width <= 0.015 && rectangle.height <= 0.015
          && rectangle.west > -Math.PI + 0.00001 && rectangle.east < Math.PI - 0.00001 && rectangle.east > rectangle.west
          && rectangle.north < 1.25 && rectangle.south > -1.25) {
          patches = heightmapPatches(owner, mesh, data._skirtHeight);
          canSubdivide = false;
        }
      }
      if (!prior || prior.minimumHeight !== minimumHeight || prior.maximumHeight !== maximumHeight
        || prior.mesh !== mesh || prior.patches !== patches) {
        regions.set(owner, {
          minimumHeight,
          maximumHeight,
          mesh,
          patches,
        });
        updated = true;
      }
    }
    for (const tile of regions.keys()) {
      if (!tiles.has(tile)) {
        regions.delete(tile);
        updated = true;
      }
    }
    if (updated)
      this.revision++;
  }

  // Bound each overlap separately. Applying a distant peak's elevation to
  // the foreground can make the combined box straddle the camera and shade
  // the entire viewport. Cesium already exaggerates tileBoundingRegion.
  project(coverage: ReturnType<typeof fillCoverage>, clip: Cartesian4, projection: Matrix4, context: NonNullable<RenderFrameState['context']>): boolean {
    const { regions: terrain, revision } = this;
    const { rectangle, boxes } = coverage;
    if (rectangle.width === 0 || rectangle.height === 0)
      return false;
    if (coverage.revision !== revision) {
      for (const tile of boxes.keys()) {
        if (!terrain.has(tile)) {
          boxes.delete(tile);
          coverage.local = undefined;
        }
      }
      for (const [tile, region] of terrain) {
        if (boxes.get(tile)?.region === region)
          continue;
        const overlap = Rectangle.intersection(tile.rectangle, rectangle, scratchIntersection);
        if (!overlap)
          continue;
        OrientedBoundingBox.fromRectangle(overlap, region.minimumHeight, region.maximumHeight, this._ellipsoid, scratchBox);
        boxes.set(tile, {
          region,
          overlap: Rectangle.clone(overlap),
          corners: OrientedBoundingBox.computeCorners(scratchBox),
        });
        coverage.local = undefined;
      }
      coverage.revision = revision;
    }
    Cartesian4.fromElements(1, 1, -1, -1, clip);
    let hasPatches = false;
    for (const entry of boxes.values()) {
      hasPatches ||= !!entry.region.patches;
      extendClip(clip, entry.corners, projection);
    }
    if (clip.x >= clip.z || clip.y >= clip.w)
      return false;
    const { drawingBufferWidth: width, drawingBufferHeight: height } = context;
    if (!hasPatches || !width || !height || (clip.z - clip.x) * (clip.w - clip.y) < 0.08)
      return true;
    const local = coverage.local ??= new LocalProjection(boxes.values());
    const refined = local.clip;
    if (!local.contains(projection)) {
      // Fall back to the current coarse rectangle during rapid motion.
      if (this._remainingBoxes < local.parts.length)
        return true;
      this._remainingBoxes -= local.parts.length;
      Matrix4.clone(projection, local.matrix);
      const { center } = local;
      const w = projection[3] * center.x + projection[7] * center.y + projection[11] * center.z + projection[15];
      local.tolerance = Math.max(1, Math.abs(w), local.radius) * 0.008;
      Cartesian4.fromElements(1, 1, -1, -1, refined);
      for (const part of local.parts)
        extendClip(refined, part, projection, local.tolerance);
    }
    if (refined.x >= refined.z || refined.y >= refined.w)
      return false;
    // Depth resolves at ridges can reconstruct points outside the local
    // height interval. A pixel alone missed mountain-edge samples in the
    // low-angle views. Retain 8% of each original span (at least two
    // drawing-buffer pixels), never expanding the original MSAA boundary.
    const dx = Math.max(4 / width, (clip.z - clip.x) * 0.08);
    const dy = Math.max(4 / height, (clip.w - clip.y) * 0.08);
    clip.x = Math.max(clip.x, refined.x - dx);
    clip.y = Math.max(clip.y, refined.y - dy);
    clip.z = Math.min(clip.z, refined.z + dx);
    clip.w = Math.min(clip.w, refined.w + dy);
    return clip.x < clip.z && clip.y < clip.w;
  }
}
