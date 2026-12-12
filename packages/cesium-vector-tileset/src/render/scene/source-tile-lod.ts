import type { MapProjection } from 'cesium';
import type { WorldCoordinateHelper } from '../../geo/world-coordinate-helper';
import type { CameraFocus } from './camera-focus';
import type { RenderFrameState } from './render-frame';
import { Cartesian2, Cartesian3, IntersectionTests, Ray, SceneMode, WebMercatorProjection } from 'cesium';
import { latFromMercatorY, lngFromMercatorX, mercatorXfromLng, mercatorYfromLat, mercatorZfromAltitude } from '../../geo/mercator-coordinate';
import { MAX_TILE_ZOOM } from '../../geo/world-bounds';
import { OverscaledTileID } from '../../tile/tile-id';
import { columbusCameraFocus, globeCameraFocus } from './camera-focus';

interface SourceLodCamera {
  x: number;
  y: number;
  height: number;
  centerDistance: number;
  fov: number;
  variable: boolean;
  globe: boolean;
}

/** Capture the actual ground camera once per pose, including projected CV axes. */
export function sourceLodCamera(frame: RenderFrameState, projection: MapProjection, width: number, height: number, focus?: CameraFocus | null): SourceLodCamera | undefined {
  const finiteFocus = frame.mode === SceneMode.COLUMBUS_VIEW
    ? focus === undefined
      ? columbusCameraFocus(frame.camera, projection, height)
      : focus
    : frame.mode === SceneMode.SCENE3D
      ? focus === undefined
        ? globeCameraFocus(frame.camera, projection, width, height)
        : focus
      : undefined;
  const fov = (frame.camera.frustum as { fovy?: number }).fovy;
  if (fov === undefined || !(fov > 0 && fov < Math.PI))
    return undefined;
  const ray = finiteFocus
    ? undefined
    : frame.camera.getPickRay(new Cartesian2(width / 2, height / 2));
  let center;
  let position;
  let normal: Cartesian3;
  let finiteCenterDistance: number | undefined;
  if (frame.mode === SceneMode.SCENE3D) {
    position = projection.ellipsoid.cartesianToCartographic(frame.camera.positionWC);
    normal = projection.ellipsoid.geodeticSurfaceNormal(frame.camera.positionWC);
    if (finiteFocus) {
      // Globe focus is an actual surface/horizon point. Source zoom and
      // ground range share that point; no virtual sky elevation is involved.
      center = { longitude: finiteFocus.center.longitude * Math.PI / 180, latitude: finiteFocus.center.latitude * Math.PI / 180, height: 0 };
    }
    else {
      if (!ray)
        return undefined;
      const intersection = IntersectionTests.rayEllipsoid(ray, projection.ellipsoid);
      if (!intersection)
        return undefined;
      center = projection.ellipsoid.cartesianToCartographic(Ray.getPoint(ray, intersection.start, new Cartesian3()));
    }
  }
  else if (frame.mode === SceneMode.COLUMBUS_VIEW) {
    const camera = frame.camera.positionWC;
    position = projection.unproject(new Cartesian3(camera.y, camera.z, camera.x));
    normal = Cartesian3.UNIT_X;
    if (finiteFocus) {
      // MapLibre's virtual center elevation moves its target plane. Our CV
      // source geometry stays on projected height zero, so its tile distance
      // retains the actual camera-to-ground height even at a horizontal view.
      // Only center distance uses the finite focus: intersecting the real
      // center ray would approach infinity and over-refine the nearby tiles.
      center = projection.unproject(new Cartesian3(camera.y, camera.z, 0));
      const direction = frame.camera.directionWC;
      const north = direction.z / (projection instanceof WebMercatorProjection
        ? 1
        : Math.cos(position.latitude));
      finiteCenterDistance = finiteFocus.cameraToCenterDistance * Math.hypot(direction.x, direction.y, north)
        / (2 * Math.PI * projection.ellipsoid.maximumRadius);
    }
    else {
      if (!ray)
        return undefined;
      const distance = -ray.origin.x / ray.direction.x;
      if (!Number.isFinite(distance) || distance < 0)
        return undefined;
      const point = Ray.getPoint(ray, distance, new Cartesian3());
      center = projection.unproject(new Cartesian3(point.y, point.z, 0));
    }
  }
  else {
    return undefined;
  }
  if (!center || !position || Math.abs(position.latitude) >= Math.PI / 2 || Math.abs(center.latitude) >= Math.PI / 2)
    return undefined;
  const degrees = 180 / Math.PI;
  const x = mercatorXfromLng(position.longitude * degrees);
  const y = mercatorYfromLat(position.latitude * degrees);
  const centerX = mercatorXfromLng(center.longitude * degrees);
  const centerY = mercatorYfromLat(center.latitude * degrees);
  const distanceX = centerX - x - Math.round(centerX - x);
  // Columbus View's three world axes are projected metres. Its height must
  // share X/Y's world scale, unlike physical altitude on the 3D ellipsoid.
  const circumference = 2 * Math.PI * projection.ellipsoid.maximumRadius;
  const altitude = frame.mode === SceneMode.COLUMBUS_VIEW
    ? position.height / circumference
    : mercatorZfromAltitude(position.height, position.latitude * degrees);
  const centerAltitude = frame.mode === SceneMode.COLUMBUS_VIEW
    ? center.height / circumference
    : mercatorZfromAltitude(center.height, center.latitude * degrees);
  const distanceZ = Math.abs(altitude - centerAltitude);
  const centerDistance = finiteCenterDistance ?? Math.hypot(distanceX, centerY - y, distanceZ);
  if (!(distanceZ > 0 && centerDistance > 0) || ![x, y, distanceZ, centerDistance].every(Number.isFinite))
    return undefined;
  // LOD pitch combines the actual ground height with the measured or finite
  // center distance, rather than Native's ENU Camera.pitch.
  const pitch = Math.acos(Math.min(1, distanceZ / centerDistance)) * degrees;
  const horizontalDirection = Math.sqrt(Math.max(0, 1 - Cartesian3.dot(frame.camera.directionWC, normal) ** 2));
  const sinRoll = horizontalDirection > 0
    ? Math.min(1, Math.abs(Cartesian3.dot(frame.camera.rightWC, normal)) / horizontalDirection)
    : 0;
  const zfov = fov * degrees * (Math.sqrt(1 - sinRoll ** 2) * height + sinRoll * width) / height;
  const maxConstantZoomPitch = Math.max(0, Math.min(60, 78.5 - zfov / 2));
  const globe = frame.mode === SceneMode.SCENE3D;
  return {
    x,
    y,
    height: distanceZ,
    centerDistance,
    fov,
    variable: globe || pitch > maxConstantZoomPitch,
    globe,
  };
}

/**
 * The measured Mercator camera in another world's square. Heights and
 * distances scale by the world's local size against Mercator at the camera;
 * an EPSG:4326 world keeps them, and its rows only compress towards the poles.
 */
function worldLodCamera(camera: SourceLodCamera, world: WorldCoordinateHelper): SourceLodCamera {
  const lng = lngFromMercatorX(camera.x);
  const lat = latFromMercatorY(camera.y);
  const { x, y } = world.worldFromLngLat(lng, lat);
  const scale = world.mercatorScale(lng, lat);
  return {
    ...camera,
    x,
    y,
    height: camera.height * scale,
    centerDistance: camera.centerDistance * scale,
  };
}

function integralCos(power: number, from: number, to: number): number {
  const count = 10;
  const step = (to - from) / count;
  let sum = 0;
  for (let index = 0; index < count; index++)
    sum += step * Math.cos(from + (index + 0.5) * step) ** power;
  return sum;
}

/**
 * Source LOD from MapLibre GL JS 6.14 geo/projection/covering_tiles.ts
 * createCalculateTileZoomFunction and MercatorCoveringTilesDetailsProvider.
 * Defaults 9.314/3.0, horizon 89.25 and midpoint integration are source rules,
 * not Native tuning. Globe still authorizes the candidate footprint.
 */
export class SourceTileLod {
  private readonly _pitchBehavior: number;

  private readonly _zoomAdjustment: number;

  private readonly _camera: SourceLodCamera | undefined;

  private readonly _centerZoom: number;

  private readonly _minZoom: number;

  private readonly _maxZoom: number;

  private readonly _round: boolean;

  private readonly _reparse: boolean;

  private readonly _world: WorldCoordinateHelper;
  // A LOD instance belongs to one frozen camera/source selection. Separate
  // worlds and levels keep the numeric x + y * world keys exact through z25.

  private readonly _desiredZoomByWrap = new Map<number, Map<number, number>[]>();

  get maxZoom(): number {
    return this._maxZoom;
  }

  sameSelection(other: SourceTileLod): boolean {
    if (this._camera?.variable || other._camera?.variable)
      return this === other;
    return this._minZoom === other._minZoom && this._maxZoom === other._maxZoom && this._reparse === other._reparse
      && (this._round
        ? Math.round(this._centerZoom)
        : Math.floor(this._centerZoom))
      === (other._round
        ? Math.round(other._centerZoom)
        : Math.floor(other._centerZoom));
  }

  constructor(camera: SourceLodCamera | undefined, centerZoom: number, minZoom: number, maxZoom: number, round: boolean, world: WorldCoordinateHelper, reparse = false) {
    // Globe permits variable source detail above covering zoom four,
    // independently of pitch (GlobeCoveringTilesDetailsProvider).
    const measured = camera?.globe && (round
      ? Math.round(centerZoom)
      : Math.floor(centerZoom)) <= 4
      ? { ...camera, variable: false }
      : camera;
    this._world = world;
    this._camera = measured && world.descriptor.kind !== 'mercator'
      ? worldLodCamera(measured, world)
      : measured;
    this._centerZoom = centerZoom;
    this._minZoom = minZoom;
    this._maxZoom = maxZoom;
    this._round = round;
    this._reparse = reparse;
    if (this._camera?.variable) {
      const camera = this._camera;
      const horizon = 89.25 * Math.PI / 180;
      const behavior = 2 * ((9.314 - 1) / Math.log2(Math.cos(horizon - camera.fov) / Math.cos(horizon)) - 1);
      const pitch = Math.acos(Math.min(1, camera.height / camera.centerDistance));
      const highest = Math.min(horizon, pitch + camera.fov / 2);
      const lowest = Math.min(highest, pitch - camera.fov / 2);
      const count = integralCos(behavior - 1, lowest, highest);
      const countAtZero = 2 * integralCos(behavior - 1, 0, camera.fov / 2);
      this._pitchBehavior = behavior;
      this._zoomAdjustment = Math.log2(Math.max(1, count / countAtZero / 3.0)) / 2;
    }
    else {
      this._pitchBehavior = 0;
      this._zoomAdjustment = 0;
    }
  }

  /**
   * The level the LOD wants at this candidate's closest point, MapLibre's
   * coveringTiles node value. A covering splits a tile while its level stays
   * below this and emits the tile as soon as it does not.
   */
  desiredZoom(id: OverscaledTileID): number {
    const { canonicalZoom, x, y } = this._clampedID(id);
    return this._desiredZoom(canonicalZoom, x, y, id.wrap);
  }

  /** Walk this candidate's ancestors with the same stopping rule as coveringTiles. */
  select(id: OverscaledTileID): OverscaledTileID | undefined {
    const { canonicalZoom, x, y } = this._clampedID(id);
    // Constant LOD first stops at its desired zoom; variable LOD must still
    // inspect every authorized ancestor, sharing work with nearby candidates.
    const firstZoom = this._camera?.variable
      ? 0
      : this._desiredZoom(0, 0, 0, id.wrap);
    for (let zoom = firstZoom; zoom < canonicalZoom; zoom++) {
      const ancestorX = x >> (canonicalZoom - zoom);
      const ancestorY = y >> (canonicalZoom - zoom);
      if (zoom >= this._desiredZoom(zoom, ancestorX, ancestorY, id.wrap)) {
        return zoom < this._minZoom
          ? undefined
          : new OverscaledTileID(zoom, id.wrap, zoom, ancestorX, ancestorY, this._world);
      }
    }
    if (canonicalZoom < this._minZoom)
      return undefined;
    return this.resolve(id);
  }

  /**
   * The tile a candidate resolves to once its own level is known to be at or
   * beyond the desired zoom there, MapLibre's coveringTiles emission. Canonical
   * and overscaled zoom are separate: reaching a source's terminal canonical
   * footprint does not authorize every parsed generation, so a candidate
   * stopping at that footprint is named at the generation the source is asked
   * for. Every other level keeps the candidate's own generation.
   */
  resolve(id: OverscaledTileID): OverscaledTileID {
    const { canonicalZoom, overscaledZoom, x, y } = this._clampedID(id);
    const terminal = Math.max(canonicalZoom, this._desiredZoom(canonicalZoom, x, y, id.wrap));
    if (this._reparse) {
      const parsedZoom = canonicalZoom === this._maxZoom
        ? terminal
        : canonicalZoom;
      return new OverscaledTileID(parsedZoom, id.wrap, canonicalZoom, x, y, this._world);
    }
    const selectedZoom = Math.min(overscaledZoom, terminal);
    return selectedZoom === id.overscaledZ && canonicalZoom === id.canonical.z
      ? id
      : new OverscaledTileID(selectedZoom, id.wrap, canonicalZoom, x, y, this._world);
  }

  allows(id: OverscaledTileID): boolean {
    return this.select(id)?.equals(id) ?? false;
  }

  /**
   * A candidate resolved into the source's own zoom limits, in the copy
   * `_desiredZoom` expects.
   * @internal
   */
  private _clampedID(id: OverscaledTileID): { canonicalZoom: number; overscaledZoom: number; x: number; y: number } {
    const capped = (this._reparse ? id.canonical.z : id.overscaledZ) > this._maxZoom;
    const canonicalZoom = capped
      ? Math.min(id.canonical.z, this._maxZoom)
      : id.canonical.z;
    return {
      canonicalZoom,
      overscaledZoom: capped ? this._maxZoom : id.overscaledZ,
      x: id.canonical.x >> (id.canonical.z - canonicalZoom),
      y: id.canonical.y >> (id.canonical.z - canonicalZoom),
    };
  }

  /**
   * @internal
   */
  private _desiredZoom(zoom: number, tileX: number, tileY: number, wrap: number): number {
    const camera = this._camera;
    let desired = this._centerZoom;
    let cache: Map<number, number> | undefined;
    let key = 0;
    if (camera?.variable) {
      const world = 2 ** zoom;
      let levels = this._desiredZoomByWrap.get(wrap);
      if (!levels) {
        levels = [];
        this._desiredZoomByWrap.set(wrap, levels);
      }
      cache = levels[zoom] ??= new Map();
      key = tileX + tileY * world;
      const cached = cache.get(key);
      if (cached !== undefined)
        return cached;
      // Unwrap the actual camera to this source world before measuring the
      // closest point of the tile AABB, including date-line crossings.
      const midpoint = wrap + (tileX + 0.5) / world;
      const x = this._world.wraps
        ? camera.x + Math.round(midpoint - camera.x)
        : camera.x;
      const minX = wrap + tileX / world;
      const minY = tileY / world;
      const dx = Math.max(minX - x, 0, x - minX - 1 / world);
      const dy = Math.max(minY - camera.y, 0, camera.y - minY - 1 / world);
      const distance = Math.hypot(dx, dy);
      desired += Math.log2(camera.centerDistance / Math.hypot(distance, camera.height) / Math.max(0.5, Math.cos(camera.fov / 2)));
      desired += this._pitchBehavior * Math.log2(Math.cos(Math.atan(distance / camera.height))) / 2;
      desired -= this._zoomAdjustment;
    }
    const result = Math.max(0, Math.min(this._reparse ? MAX_TILE_ZOOM : this._maxZoom, this._round
      ? Math.round(desired)
      : Math.floor(desired)));
    cache?.set(key, result);
    return result;
  }
}
