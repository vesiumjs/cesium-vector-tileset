import type { BoundingSphere } from 'cesium';
import type { LinePaintUniforms, UniformLineExtent } from './draw-batch';
import type { ReplayDrawCommand } from './draw-command-replay';
import type { RenderFrameState } from './render-frame';
import type { TerrainAtlas } from './terrain-atlas';
import type { TerrainOcclusion } from './terrain-occlusion';
import { Cartesian2, Cartesian3, Cartesian4, CullingVolume, Ellipsoid, OrthographicFrustum, PerspectiveFrustum, SceneMode } from 'cesium';
import { LINE_RANGE_SIZE, lineRanges } from '../geometry/line-ranges';
import { linePaintForOwner, uniformLineExtentForOwner } from './draw-batch';
import { DrawCommandReplay } from './draw-command-replay';

export interface LineVisibilityScene {
  useWebVR?: boolean;
  _view?: { passState?: { viewport?: { x: number; y: number; width: number; height: number } } };
}

/** Native retains near-plane clipping for every interval that crosses the eye. */
export class LineVisibility {
  private readonly _volume = new CullingVolume(Array.from({ length: 4 }, () => new Cartesian4()));

  private readonly _planeMargins = new Float64Array(4);
  private _inverseRadiiSquared = Ellipsoid.WGS84.oneOverRadiiSquared;
  private _nearMargin = 0;
  private _farMargin = 0;

  private readonly _position = new Cartesian3();

  private readonly _direction = new Cartesian3();

  private readonly _pixelSize = new Cartesian2();

  private readonly _runs = new WeakMap<object, DrawCommandReplay[]>();
  private _enabled = false;

  private _perspective = false;

  private _near = 0;

  private _pixelRatio = 0;

  prepare(frame: RenderFrameState, mode: SceneMode, scene?: LineVisibilityScene): void {
    this._enabled = false;
    if (mode !== SceneMode.SCENE3D || !frame.passes?.render || frame.passes.pick || scene?.useWebVR !== false)
      return;
    const viewport = scene._view?.passState?.viewport;
    const width = frame.context?.drawingBufferWidth;
    const height = frame.context?.drawingBufferHeight;
    const ratio = frame.pixelRatio;
    if (!viewport || viewport.x !== 0 || viewport.y !== 0 || viewport.width !== width || viewport.height !== height
      || !width || !height || !ratio || !Number.isFinite(width) || !Number.isFinite(height) || !Number.isFinite(ratio)
      || width <= 0 || height <= 0 || ratio <= 0) {
      return;
    }
    const frustum = frame.camera.frustum;
    if (frustum instanceof PerspectiveFrustum) {
      if (frustum.xOffset !== 0 || frustum.yOffset !== 0 || frustum.fov === undefined || !Number.isFinite(frustum.fov) || frustum.fov <= 0 || frustum.fov >= Math.PI)
        return;
    }
    else if (frustum instanceof OrthographicFrustum) {
      if (frustum.width === undefined || !Number.isFinite(frustum.width) || frustum.width <= 0)
        return;
    }
    else {
      return;
    }
    if (!Number.isFinite(frustum.near) || frustum.near <= 0 || !Number.isFinite(frustum.far) || frustum.far <= frustum.near
      || frustum.aspectRatio === undefined || !Number.isFinite(frustum.aspectRatio) || frustum.aspectRatio <= 0) {
      return;
    }
    const position = frame.camera.positionWC;
    const direction = frame.camera.directionWC;
    if (!position || !direction || ![
      position.x,
      position.y,
      position.z,
      direction.x,
      direction.y,
      direction.z,
    ].every(Number.isFinite)
    || Math.abs(Cartesian3.magnitudeSquared(direction) - 1) > 1e-12) {
      return;
    }
    const planes = (frame.cullingVolume as CullingVolume | undefined)?.planes;
    if (!planes || planes.length < 4)
      return;
    for (let index = 0; index < 4; index++) {
      const plane = planes[index];
      if (![plane.x, plane.y, plane.z, plane.w].every(Number.isFinite))
        return;
      Cartesian4.clone(plane, this._volume.planes[index]);
    }
    frustum.getPixelDimensions(width, height, 1, 1, this._pixelSize);
    if (![this._pixelSize.x, this._pixelSize.y].every(value => Number.isFinite(value) && value > 0))
      return;
    Cartesian3.clone(position, this._position);
    Cartesian3.clone(direction, this._direction);
    this._inverseRadiiSquared = (frame.mapProjection?.ellipsoid ?? Ellipsoid.WGS84).oneOverRadiiSquared;
    this._planeMargins.fill(0);
    this._nearMargin = this._farMargin = 0;
    this._perspective = frustum instanceof PerspectiveFrustum;
    this._near = frustum.near;
    this._pixelRatio = ratio;
    this._enabled = true;
  }

  // Keep Native's source and pick commands intact. Only split the final
  // ordered color draw when a gap saves enough work for another submission.
  appendVisible<T extends ReplayDrawCommand>(source: T, paint: LinePaintUniforms | undefined, extent: UniformLineExtent | undefined, terrain: TerrainAtlas, output: T[]): boolean {
    if (!this._enabled || !extent || !paint || !source.vertexArray || source.offset || source.castShadows)
      return false;
    const ranges = lineRanges.get(source.vertexArray as object);
    if (!ranges || (source.count !== undefined && source.count !== ranges.count))
      return false;
    const { spheres, count } = ranges;
    let first = -1;
    let end = 0;
    let run = 0;
    // One conservative expansion covers every run of this command.
    // Per-run work is a depth test and at most four plane dot products.
    const bounds = source.boundingVolume;
    if (!bounds)
      return false;
    const padding = this._padding(bounds, paint, extent);
    if (!Number.isFinite(padding))
      return false;
    this._terrainMargins(bounds, terrain);
    for (let k = 0, index = 0; k < spheres.length; k += 4, index += LINE_RANGE_SIZE) {
      if (this._outside(spheres[k], spheres[k + 1], spheres[k + 2], spheres[k + 3], padding))
        continue;
      if (first < 0) {
        first = index;
      }
      else if (index - end >= 8 * LINE_RANGE_SIZE) {
        output.push(this._range(source, run++, first, end));
        first = index;
      }
      end = Math.min(index + LINE_RANGE_SIZE, count);
    }
    if (first === 0 && end === count)
      return false;
    if (first >= 0)
      output.push(this._range(source, run, first, end));
    return true;
  }

  // Trim only the ends of existing ordered draws. Holes in the middle
  // must not produce additional submissions or reorder blended triangles.
  visibleRange<T extends ReplayDrawCommand>(command: T, terrain: TerrainAtlas, occlusion: TerrainOcclusion): T | null | undefined {
    const bounds = command.boundingVolume;
    if (!this._enabled || !this._perspective || !bounds || !command.vertexArray || command.castShadows)
      return;
    const ranges = lineRanges.get(command.vertexArray as object);
    if (!ranges)
      return;
    const extent = uniformLineExtentForOwner(command.owner);
    const paint = linePaintForOwner(command.owner);
    if (!extent || !paint)
      return;
    const { spheres } = ranges;
    const padding = this._padding(bounds, paint, extent);
    if (!Number.isFinite(padding))
      return;
    const start = command.offset ?? 0;
    const end = start + (command.count ?? ranges.count);
    let first = start;
    let last = end;
    if (start % LINE_RANGE_SIZE || end > ranges.count)
      return;
    const hidden = (k: number) => occlusion.hidden(spheres[k], spheres[k + 1], spheres[k + 2], spheres[k + 3] + padding, terrain.minimum, terrain.maximum);
    while (first < end && hidden(first / LINE_RANGE_SIZE * 4))
      first += LINE_RANGE_SIZE;
    if (first >= end)
      return null;
    while (last > first + LINE_RANGE_SIZE && hidden(Math.floor((last - 1) / LINE_RANGE_SIZE) * 4))
      last = Math.floor((last - 1) / LINE_RANGE_SIZE) * LINE_RANGE_SIZE;
    if (first !== start || last !== end)
      return this._range(command, 0, first, last);
  }

  private _range<T extends ReplayDrawCommand>(source: T, run: number, first: number, end: number): T {
    let runs = this._runs.get(source);
    if (!runs) {
      runs = [];
      this._runs.set(source, runs);
    }
    const replay = runs[run] ??= new DrawCommandReplay(source);
    const command = replay.update(source);
    command.offset = first;
    command.count = end - first;
    return command as T;
  }

  outside(bounds: BoundingSphere | undefined, paint: LinePaintUniforms | undefined, extent: UniformLineExtent | undefined, terrain: TerrainAtlas): boolean {
    if (!this._enabled || !bounds || !paint || !extent)
      return false;
    const { center, radius } = bounds;
    this._terrainMargins(bounds, terrain);
    return this._outside(center.x, center.y, center.z, radius, this._padding(bounds, paint, extent, terrain.extent));
  }

  // Heights displace vertices along the geodetic normal. A spherical
  // expansion by the highest peak keeps kilometres of offscreen roads in
  // a low-angle view. Project the height interval onto each plane instead.
  private _terrainMargins(bounds: BoundingSphere, terrain: TerrainAtlas): void {
    const { minimum, maximum, extent } = terrain;
    if (!extent)
      return;
    const { center, radius } = bounds;
    const inv = this._inverseRadiiSquared;
    const x = center.x * inv.x;
    const y = center.y * inv.y;
    const z = center.z * inv.z;
    const length = Math.sqrt(x * x + y * y + z * z);
    // Bound the change of the normalized vector as in terrainDisplacement.
    // Include roundoff in the shader's single-precision normal.
    const variation = 2 * radius * Math.max(inv.x, inv.y, inv.z) / length + 1e-5;
    if (!(variation < 1)) {
      this._planeMargins.fill(extent);
      this._nearMargin = this._farMargin = extent;
      return;
    }
    const error = variation * extent;
    for (let i = 0; i < 4; i++) {
      const p = this._volume.planes[i];
      const dot = (p.x * x + p.y * y + p.z * z) / length;
      this._planeMargins[i] = Math.max(dot * minimum, dot * maximum) + error;
    }
    const d = this._direction;
    const dot = (d.x * x + d.y * y + d.z * z) / length;
    this._nearMargin = error - Math.min(dot * minimum, dot * maximum);
    this._farMargin = error + Math.max(dot * minimum, dot * maximum);
  }

  private _padding(bounds: BoundingSphere, paint: LinePaintUniforms, extent: UniformLineExtent, height = 0): number {
    const { center } = bounds;
    const radius = bounds.radius + height;
    const { widthFactor, miterLimit } = extent;
    const metersPerPixel = paint.metersPerPixel;
    if (!Number.isFinite(radius) || !Number.isFinite(paint.width)
      || !Number.isFinite(paint.shape.z) || !Number.isFinite(widthFactor)
      || !Number.isFinite(miterLimit)
      || radius < 0 || paint.width < 0 || !metersPerPixel || metersPerPixel < 0 || widthFactor < 0 || miterLimit < 0) {
      return Infinity;
    }
    const distance = Cartesian3.distance(this._position, center) + radius;
    const cornerFactor = Math.max(Math.SQRT2, miterLimit);
    // The shader now expands the painted stroke in the ground plane. Its
    // WGS84 Jacobian can be bounded from the source sphere's outer radius,
    // including elevated geometry, without depending on camera distance.
    const groundScale = Math.max(1, (Cartesian3.magnitude(center) + radius) / Ellipsoid.WGS84.minimumRadius);
    const groundExpansion = (paint.shape.x * 0.5 + widthFactor * paint.width * (paint.shape.x > 0
      ? 1
      : 0.5)
    + Math.abs(paint.shape.y) * 2 + 0.5 / this._pixelRatio)
  * metersPerPixel * groundScale * cornerFactor;
    // Keep device-pixel sample padding separate from the ground stroke. The
    // farthest point supplies its conservative perspective pixel footprint.
    const pixelPadding = 1.5 * cornerFactor * Math.max(this._pixelSize.x, this._pixelSize.y)
      * (this._perspective ? distance : 1);
    return groundExpansion + pixelPadding;
  }

  private _outside(x: number, y: number, z: number, radius: number, expansion: number): boolean {
    const depth = (x - this._position.x) * this._direction.x
      + (y - this._position.y) * this._direction.y
      + (z - this._position.z) * this._direction.z;
    if (depth - radius <= this._near + this._nearMargin)
      return depth + radius + expansion + this._farMargin < 0;
    // The normalized side planes are already copied in prepare. Only
    // OUTSIDE matters, so avoid converting every Cartesian4 back to Plane.
    const expandedRadius = radius + expansion;
    if (!Number.isFinite(expandedRadius))
      return false;
    for (let i = 0; i < 4; i++) {
      const p = this._volume.planes[i];
      if (p.x * x + p.y * y + p.z * z + p.w < -expandedRadius - this._planeMargins[i])
        return true;
    }
    return false;
  }
}
