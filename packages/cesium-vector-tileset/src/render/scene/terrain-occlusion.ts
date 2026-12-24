import type { RenderFrameState } from './render-frame';
import type { TerrainMesh } from './terrain-height';
import { Cartesian3, HeightmapTerrainData, PerspectiveFrustum, Rectangle, SceneMode } from 'cesium';

const COLUMNS = 192;
const ROWS = 128;
const point = new Cartesian3();

interface Heightmap extends TerrainMesh {
  encoding: TerrainMesh['encoding'] & { decodePosition: (vertices: ArrayLike<number>, index: number, result: Cartesian3) => Cartesian3 };
}

interface Occluder {
  boundingVolume?: { center: Cartesian3; radius: number };
  owner: { data: { terrainData?: object } };
}

// A cell stores an upper bound on view depth for EVERY ray through it.
// Empty cells never occlude. Each tile contributes only its own certified
// interior, so gaps at LOD seams and unresolved silhouettes remain visible.
export class TerrainOcclusion {
  private readonly _depth = new Float64Array(COLUMNS * ROWS);
  private readonly _lower = new Float64Array(COLUMNS);
  private readonly _high = new Float64Array(COLUMNS);
  private readonly _low = new Float64Array(COLUMNS);
  private readonly _eye = new Cartesian3();
  private readonly _right = new Cartesian3();
  private readonly _up = new Cartesian3();
  private readonly _direction = new Cartesian3();
  private _sx = 0;
  private _sy = 0;
  private _padX = 0;
  private _padY = 0;
  private _nearest = Infinity;
  private _limit = 0;
  private _meshes = new WeakSet<Heightmap>();
  private _contributors = 0;
  private _complete = false;
  private _tested = new WeakSet<object>();
  private _width = 0;
  private _height = 0;

  prepare(frame: RenderFrameState, commands: readonly Occluder[]): boolean {
    const camera = frame.camera;
    const scene = camera._scene;
    const globe = scene?.globe;
    const frustum = camera.frustum;
    if (!globe || !frame.passes?.render || frame.passes.pick || frame.mode !== SceneMode.SCENE3D
      || !globe.depthTestAgainstTerrain || globe.translucency?.enabled || scene.verticalExaggeration !== 1
      || !(frustum instanceof PerspectiveFrustum) || frustum.xOffset || frustum.yOffset
      || !(frame as RenderFrameState & { useLogDepth?: boolean }).useLogDepth
      || !frame.context?.drawingBufferWidth || !frame.context.drawingBufferHeight) {
      return false;
    }
    const native = scene as {
      _view?: { globeDepth?: object };
      logarithmicDepthFarToNearRatio?: number;
      debugCommandFilter?: unknown;
      useWebVR?: boolean;
    };
    const surface = globe as {
      cartographicLimitRectangle?: Rectangle;
      clippingPlanes?: object;
      clippingPolygons?: object;
      material?: object;
      _surface: { _tileProvider?: { _debug?: { wireframe?: boolean } } };
    };
    if (frustum.fov === undefined || frustum.fov > Math.PI / 2 || !native._view?.globeDepth || native.debugCommandFilter || native.useWebVR
      || surface.clippingPlanes || surface.clippingPolygons || surface.material || surface._surface._tileProvider?._debug?.wireframe
      || !Rectangle.equals(surface.cartographicLimitRectangle, Rectangle.MAX_VALUE)) {
      return false;
    }

    const projection = frustum.projectionMatrix;
    if (projection[0] < 1 || projection[5] < 1)
      return false;
    const width = frame.context.drawingBufferWidth;
    const height = frame.context.drawingBufferHeight;
    const limit = Math.min(frustum.far, (native.logarithmicDepthFarToNearRatio ?? 0) * frustum.near);
    const sx = projection[0] * COLUMNS / 2;
    const sy = projection[5] * ROWS / 2;
    // The table represents rays from a fixed eye, in its original basis.
    // A turn changes the viewport, not the visibility along those rays.
    // Validate every contributing mesh against the *current* globe draws.
    let reuse = this._sx === sx && this._sy === sy && this._limit === limit
      && this._width === width && this._height === height
      && Cartesian3.equals(this._eye, camera.positionWC)
      && Cartesian3.dot(this._direction, camera.directionWC) > 0.99995
      && Cartesian3.dot(this._up, camera.upWC) > 0.99995;
    if (reuse) {
      let active = 0;

      for (const command of commands) {
        const mesh = (command.owner.data as { renderedMesh?: Heightmap }).renderedMesh;
        if (mesh && !this._tested.has(mesh))
          this._complete = false;
        if (mesh && this._meshes.has(mesh))
          active++;
      }
      reuse = active === this._contributors;
    }
    if (!reuse) {
      // Invalidate before any new mesh can contribute. Repeated translation
      // costs only the pose check. Defer clearing the table until needed.
      this._complete = false;
      this._nearest = Infinity;
      if (this._contributors) {
        this._meshes = new WeakSet();
        this._contributors = 0;
      }
      Cartesian3.clone(camera.positionWC, this._eye);
      Cartesian3.clone(camera.rightWC, this._right);
      Cartesian3.clone(camera.upWC, this._up);
      Cartesian3.clone(camera.directionWC, this._direction);
      this._sx = sx;
      this._sy = sy;
      this._width = width;
      this._height = height;
      this._limit = limit;
      this._padX = 2 * COLUMNS / width;
      this._padY = 2 * ROWS / height;

      return false;
    }
    if (this._complete)
      return this._nearest < Infinity;
    this._tested = new WeakSet();
    this._complete = true;
    // One mesh per render. A changing camera never incurs a synchronous
    // rebuild of the full horizon. Untested cells keep their infinite depth.
    for (const command of commands) {
      const grid = command.owner.data as { renderedMesh?: Heightmap; terrainData?: HeightmapTerrainData & { _mesh?: TerrainMesh } };
      const mesh = grid.renderedMesh;
      if (!mesh)
        continue;
      this._tested.add(mesh);
      const sphere = command.boundingVolume;
      if (!sphere)
        continue;
      const distance = Cartesian3.dot(Cartesian3.subtract(sphere.center, this._eye, point), this._direction);
      const near = distance - sphere.radius;
      const far = distance + sphere.radius;
      if (near < Math.max(500, frustum.near + 10) || far > Math.min(50000, limit / 2))
        continue;
      if (this._meshes.has(mesh) || !(grid.terrainData instanceof HeightmapTerrainData) || grid.terrainData._mesh !== mesh)
        continue;
      const size = mesh.northIndicesWestToEast.length;
      if (size < 17 || size > 513 || size !== mesh.westIndicesSouthToNorth.length || mesh.indexCountWithoutSkirts !== 6 * (size - 1) ** 2)
        continue;
      if (!this._contributors)
        this._depth.fill(Infinity);
      this._rasterize(mesh, size, far + 10, this._padX + 4 * this._sx / near, this._padY + 4 * this._sy / near);
      this._meshes.add(mesh);
      this._contributors++;
      this._complete = false;
      break;
    }
    return this._nearest < Infinity;
  }

  // Cesium's regular heightmap is a continuous triangulated rectangle.
  // Project two complete grid rows and the two side edges. Between disjoint
  // row envelopes and inside both sides, the boundary winds once CCW. Even
  // a folded interior therefore contains a front-facing triangle at every
  // sample. Never connect sparse height samples by interpolating a ridge.
  private _rasterize(mesh: Heightmap, size: number, far: number, padX: number, padY: number): void {
    const { vertices, encoding } = mesh;
    const { _eye: eye, _right: right, _up: up, _direction: direction, _sx: sx, _sy: sy } = this;
    let left = -Infinity;
    let rightEdge = Infinity;
    let reverse = false;
    for (let i = 0; i < size; i++) {
      for (let edge = 0; edge < 2; edge++) {
        encoding.decodePosition(vertices, i * size + edge * (size - 1), point);
        Cartesian3.subtract(point, eye, point);
        const x = COLUMNS / 2 + sx * Cartesian3.dot(point, right) / Cartesian3.dot(point, direction);
        if (!i && !edge) {
          const first = x;
          encoding.decodePosition(vertices, size - 1, point);
          Cartesian3.subtract(point, eye, point);
          reverse = first < COLUMNS / 2 + sx * Cartesian3.dot(point, right) / Cartesian3.dot(point, direction);
        }
        if (edge === (reverse ? 0 : 1))
          left = Math.max(left, x);
        else rightEdge = Math.min(rightEdge, x);
      }
    }
    const start = Math.max(0, Math.ceil(left + padX));
    const end = Math.min(COLUMNS, Math.floor(rightEdge - padX));
    if (!(end > start))
      return;
    this._lower.fill(Infinity, start, end);
    const step = Math.ceil((size - 1) / 16);
    for (let row = 0; row < size; row += step) {
      const base = (reverse
        ? size - 1 - row
        : row) * size;
      this._high.fill(-Infinity, start, end);
      this._low.fill(Infinity, start, end);
      let px = 0;
      let py = 0;
      for (let i = 0; i < size; i++) {
        encoding.decodePosition(vertices, base + i, point);
        Cartesian3.subtract(point, eye, point);
        const z = Cartesian3.dot(point, direction);
        const x = COLUMNS / 2 + sx * Cartesian3.dot(point, right) / z;
        const y = ROWS / 2 + sy * Cartesian3.dot(point, up) / z;
        if (i) {
          const a = Math.max(start, Math.floor(Math.min(px, x) - padX));
          const b = Math.min(end, Math.ceil(Math.max(px, x) + padX));
          for (let k = a; k < b; k++) {
            this._high[k] = Math.max(this._high[k], py, y);
            this._low[k] = Math.min(this._low[k], py, y);
          }
        }
        px = x;
        py = y;
      }
      for (let x = start; x < end; x++) {
        if (this._low[x] > this._high[x])
          continue;
        const a = Math.max(0, Math.ceil(this._lower[x] + padY));
        const b = Math.min(ROWS, Math.floor(this._low[x] - padY));
        for (let j = a; j < b; j++) {
          const i = j * COLUMNS + x;
          this._depth[i] = Math.min(this._depth[i], far);
          this._nearest = Math.min(this._nearest, far);
        }
        this._lower[x] = Math.min(this._lower[x], this._high[x]);
      }
    }
  }

  hidden(x: number, y: number, z: number, radius: number, minimum: number, maximum: number): boolean {
    const { _eye: eye, _direction: d, _right: r, _up: u } = this;
    const dx = x - eye.x;
    const dy = y - eye.y;
    const dz = z - eye.z;
    const depth = d.x * dx + d.y * dy + d.z * dz;
    if (depth - radius <= this._nearest)
      return false;
    const length = Math.sqrt(x * x + y * y + z * z);
    if (length < 6000000 || depth + radius + maximum > this._limit / 2)
      return false;
    // Overbound geodetic vs radial normal, normal variation within the
    // sphere and FLOAT reconstruction. Use the full atlas height interval.
    radius += 5 + Math.max(-minimum, maximum) * (0.004 + 2 * radius / length);
    const along = (d.x * x + d.y * y + d.z * z) / length;
    // Tests use the same ray for the front surface and the road.
    // The ratio of their view depths is invariant under eye-fixed turns.
    // Keep an extra 0.1% beyond cvt_surfaceDepth's 6% tolerance.
    const near = depth - radius + Math.min(along * minimum, along * maximum);
    if (!(near > this._nearest * 1.061))
      return false;
    const far = depth + radius + Math.max(along * minimum, along * maximum);
    const cx = r.x * dx + r.y * dy + r.z * dz;
    const cy = u.x * dx + u.y * dy + u.z * dz;
    const nx = (r.x * x + r.y * y + r.z * z) / length;
    const ny = (u.x * x + u.y * y + u.z * z) / length;
    const west = cx - radius + Math.min(nx * minimum, nx * maximum);
    const east = cx + radius + Math.max(nx * minimum, nx * maximum);
    const south = cy - radius + Math.min(ny * minimum, ny * maximum);
    const north = cy + radius + Math.max(ny * minimum, ny * maximum);
    const x0 = Math.floor(COLUMNS / 2 + this._sx * west / (west < 0
      ? near
      : far) - this._padX);
    const x1 = Math.ceil(COLUMNS / 2 + this._sx * east / (east > 0
      ? near
      : far) + this._padX);
    const y0 = Math.floor(ROWS / 2 + this._sy * south / (south < 0
      ? near
      : far) - this._padY);
    const y1 = Math.ceil(ROWS / 2 + this._sy * north / (north > 0
      ? near
      : far) + this._padY);
    if (!(x0 >= 0 && x1 <= COLUMNS && y0 >= 0 && y1 <= ROWS))
      return false;
    for (let j = y0; j < y1; j++) {
      for (let i = x0; i < x1; i++) {
        if (!(this._depth[j * COLUMNS + i] * 1.061 < near))
          return false;
      }
    }
    return true;
  }
}
