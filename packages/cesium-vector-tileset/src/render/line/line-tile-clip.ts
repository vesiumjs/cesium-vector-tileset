import type { MapProjection } from 'cesium';
import type { CanonicalTileID, OverscaledTileID } from '../../tile/tile-id';
import type { RenderFrameState } from '../scene/render-frame';
import { Cartesian3, Cartesian4, Cartographic, Ellipsoid, Matrix4, Rectangle } from 'cesium';

const SURFACE_GLOBE_CLIP_FRAGMENT = `
uniform vec4 u_surface_globe_camera;
void clipSurfaceGlobe(vec3 positionEC)
{
    if (czm_sceneMode != czm_sceneMode3D)
        return;
    // Later style layers bypass scene depth to paint over buildings. Keep
    // ellipsoid occlusion independent of that policy, per fragment so a
    // segment crossing the limb retains its visible portion.
    vec3 toSurface = (czm_inverseViewRotation * positionEC) * czm_ellipsoidInverseRadii;
    float limbSquared = u_surface_globe_camera.w;
    float towardCamera = -dot(toSurface, u_surface_globe_camera.xyz);
    bool occluded = limbSquared < 0.0 ? towardCamera > 0.0
        : towardCamera > limbSquared && towardCamera * towardCamera > limbSquared * dot(toSurface, toSurface);
    if (occluded)
        discard;
}
`;

/** Clip canonical geographic tile boundaries in both scene modes. */
export const LINE_TILE_CLIP_FRAGMENT = `
#ifdef LINE_TILE_CLIP
in vec3 v_lineClip3DEye;
in vec3 v_lineClip2DEye;
#ifdef LINE_BATCH_SIZE
flat in int v_tile;
uniform mat4 u_batchPlanes[LINE_BATCH_SIZE];
uniform mat4 u_batchLatitudes[LINE_BATCH_SIZE];
#define u_line_clip_planes u_batchPlanes[v_tile]
#define u_line_clip_latitudes u_batchLatitudes[v_tile]
#else
uniform mat4 u_line_clip_planes;
uniform mat4 u_line_clip_latitudes;
#endif
uniform mat4 u_line_clip_planar;
${SURFACE_GLOBE_CLIP_FRAGMENT}

float lineLatitudeSide(vec3 originEC, vec4 shape)
{
    vec3 delta = czm_inverseViewRotation * (v_lineClip3DEye - originEC);
    vec2 radial = delta.xy / shape.z;
    // rho-rho0 as a difference of squares avoids Earth-scale cancellation.
    float radialDelta = dot(2.0 * shape.xy + radial, delta.xy)
        / (length(shape.xy + radial) + 1.0);
    // Constant geodetic latitude at every height: z=tan(phi)*rho-e²N*sin(phi).
    // The origin is on that boundary, so its constant cancels exactly.
    return delta.z - shape.w * radialDelta;
}

void clipLineTile2D()
{
    vec4 positionEC = vec4(v_lineClip2DEye, 1.0);
    if (dot(u_line_clip_planar[0], positionEC) < 0.0
        || dot(u_line_clip_planar[1], positionEC) >= 0.0
        || dot(u_line_clip_planar[2], positionEC) < 0.0
        || dot(u_line_clip_planar[3], positionEC) >= 0.0)
        discard;
}

void clipLineTile3D()
{
    clipSurfaceGlobe(v_lineClip3DEye);
    vec4 positionEC = vec4(v_lineClip3DEye, 1.0);
    // A CRS tile: great-circle planes through its corners, west and east in
    // the longitude slots and south and north in the latitude slots.
    if (u_line_clip_planes[2].x == 3.0)
    {
        if (dot(u_line_clip_planes[0], positionEC) < 0.0
            || dot(u_line_clip_planes[1], positionEC) >= 0.0
            || dot(u_line_clip_latitudes[0], positionEC) < 0.0
            || dot(u_line_clip_latitudes[1], positionEC) >= 0.0)
            discard;
        return;
    }
    // A z1 longitude interval is a hemisphere; its two edges share a plane.
    // Its across axis distinguishes the inclusive and exclusive endpoints.
    if (u_line_clip_planes[2].x == 2.0)
    {
        float radial = dot(u_line_clip_planes[0], positionEC);
        float across = dot(u_line_clip_planes[1], positionEC);
        if (radial < 0.0 || (radial == 0.0 && across >= 0.0))
            discard;
    }
    if ((u_line_clip_planes[2].x == 1.0 && dot(u_line_clip_planes[0], positionEC) < 0.0)
        || (u_line_clip_planes[2].y > 0.0 && dot(u_line_clip_planes[1], positionEC) >= 0.0)
        || (u_line_clip_planes[2].z > 0.0 && lineLatitudeSide(u_line_clip_latitudes[0].xyz, u_line_clip_latitudes[2]) < 0.0)
        || (u_line_clip_planes[2].w > 0.0 && lineLatitudeSide(u_line_clip_latitudes[1].xyz, u_line_clip_latitudes[3]) >= 0.0))
        discard;
}

void clipLineTile()
{
    // Endpoints use their own coordinates; morphing must respect both bounds.
    if (czm_morphTime > 0.0)
        clipLineTile3D();
    if (czm_morphTime < 1.0)
        clipLineTile2D();
}
#endif
`;

/** Fixed tile pixel mask shared by translated fill meshes and outlines. */
export const SURFACE_TILE_CLIP_FRAGMENT = `
in vec3 v_centerEye;
uniform mat4 u_line_clip_planar;
${SURFACE_GLOBE_CLIP_FRAGMENT}
void clipSurfaceTile()
{
    clipSurfaceGlobe(v_centerEye);
    if (czm_morphTime == 0.0)
    {
        // Native LINES interpolate the centreline, while the tile mask must
        // clip the actual pixel, including its half-pixel coverage margin.
        vec4 clip = czm_projection * vec4(v_centerEye, 1.0);
        float windowZ = czm_viewportTransformation[2][2] * clip.z / clip.w
            + czm_viewportTransformation[3][2];
        // The vec4 overload accepts linear window depth even with LOG_DEPTH.
        vec3 pixelEye = czm_windowToEyeCoordinates(
            vec4(gl_FragCoord.xy, windowZ, 1.0 / clip.w)).xyz;
        vec3 normal = czm_viewRotation * vec3(1.0, 0.0, 0.0);
        float planeDistance = dot(normal, v_centerEye);
        if (czm_sceneMode == czm_sceneMode2D)
        {
            pixelEye.z += (planeDistance - dot(normal, pixelEye)) / normal.z;
        }
        else
        {
            float denominator = dot(normal, pixelEye);
            if (denominator == 0.0)
                discard;
            float distance = planeDistance / denominator;
            if (distance <= 0.0)
                discard;
            pixelEye *= distance;
        }
        vec4 positionEye = vec4(pixelEye, 1.0);
        if (dot(u_line_clip_planar[0], positionEye) < 0.0
            || dot(u_line_clip_planar[1], positionEye) >= 0.0
            || dot(u_line_clip_planar[2], positionEye) < 0.0
            || dot(u_line_clip_planar[3], positionEye) >= 0.0)
            discard;
    }
}
`;

interface ClipUniformState {
  readonly frameState?: { readonly morphTime: number };
  readonly view: Matrix4;
  readonly ellipsoid: Ellipsoid;
}

type UniformMap = Readonly<Record<string, () => Matrix4 | Cartesian4>>;

/**
 * Planes through a CRS tile's corners bound it when the CRS answers at every
 * corner and the tile lies within a hemisphere of its centre, unlike the root
 * tile of a polar projection.
 */
function crsCornersClip(world: CanonicalTileID['world'], canonical: CanonicalTileID): boolean {
  const dimension = 2 ** canonical.z;
  const corners = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ].map(([u, v]) => [(canonical.x + u) / dimension, (canonical.y + v) / dimension]);
  if (!corners.every(([x, y]) => world.hasLngLat(x, y)))
    return false;
  const direction = (x: number, y: number) => {
    const { lng, lat } = world.lngLatFromWorld(x, y);
    return Cartesian3.fromDegrees(lng, lat, 0, Ellipsoid.UNIT_SPHERE);
  };
  const center = direction((canonical.x + 0.5) / dimension, (canonical.y + 0.5) / dimension);
  return corners.every(([x, y]) => Cartesian3.dot(direction(x, y), center) > 0);
}

/** The plane through the ellipsoid centre and two ECEF corners, `side` positive towards the tile centre. */
function greatCirclePlane(from: Cartesian3, to: Cartesian3, center: Cartesian3, side: 1 | -1): Cartesian4 {
  const normal = Cartesian3.normalize(Cartesian3.cross(from, to, new Cartesian3()), new Cartesian3());
  const sign = Math.sign(Cartesian3.dot(normal, center)) === side
    ? 1
    : -1;
  return new Cartesian4(normal.x * sign, normal.y * sign, normal.z * sign, 0);
}

/**
 * The line through two projected corners in Native's planar axes (X height,
 * Y east, Z north), `side` positive towards the projected tile centre.
 */
function projectedEdgePlane(from: Cartesian3, to: Cartesian3, center: Cartesian3, side: 1 | -1, result: Cartesian4): void {
  // Projected x is east and y is north.
  let east = from.y - to.y;
  let north = to.x - from.x;
  const length = Math.hypot(east, north);
  east /= length;
  north /= length;
  const sign = Math.sign(east * (center.x - from.x) + north * (center.y - from.y)) === side
    ? 1
    : -1;
  result.x = 0;
  result.y = east * sign;
  result.z = north * sign;
  result.w = -(result.y * from.x + result.z * from.y);
}

/** Immutable tile bounds, shared by all layers/chunks; Native owns the view. */
export class LineTileClip {
  readonly uniforms: UniformMap;
  readonly centerLongitude: number;

  private readonly _west: number;

  private readonly _east: number;

  private readonly _south: number;

  private readonly _north: number;

  private readonly _longitudePlanes: Cartesian4[];

  private readonly _latitudePlanes?: Cartesian4[];

  /**
   * `rectangle` clips a lng/lat rectangle exactly. A CRS tile's edges are
   * curves; `crs` approximates them by planes through its corners. For a
   * conformal CRS they deviate by metres within a tile of a few hundred
   * kilometres, well inside the tile buffer. `none` leaves a CRS tile that
   * planes cannot bound unclipped.
   */
  private readonly _mode: 'rectangle' | 'crs' | 'none';

  /** NW, NE, SE, SW corners and the centre of a CRS tile. */
  private readonly _crsPoints?: Cartographic[];

  private readonly _planarPlanes: Cartesian4[];

  private readonly _eyePlane = new Cartesian4();

  private readonly _origins: Cartesian3[];

  private readonly _eyeOrigin = new Cartesian3();

  private readonly _shapes: Cartesian4[];

  private readonly _packedPlanes = new Matrix4();

  private readonly _packedLatitudes = new Matrix4();

  private readonly _packedPlanar = new Matrix4();

  private readonly _globeCamera = new Cartesian4();

  private readonly _originColumn = new Cartesian4();

  private readonly _view = new Matrix4();

  private readonly _planarView = new Matrix4();

  private _uniformState!: ClipUniformState;

  private _projection?: MapProjection;

  private _projectedWith?: MapProjection;

  constructor(tileID: CanonicalTileID | OverscaledTileID) {
    const canonical = 'canonical' in tileID
      ? tileID.canonical
      : tileID;
    const { world } = canonical;
    const dimension = 2 ** canonical.z;
    // Native repeats the canonical map with a second 2D viewport. A tile's
    // world-copy identity must not move its geometry or its clip boundaries.
    // Clip boundaries keep Mercator's own closed forms, so geometry exactly
    // on a shared edge keeps a single owner; other worlds use their rectangle.
    const rectangle = world.tileRectangle(canonical.z, canonical.x, canonical.y);
    this._west = world.wraps
      ? canonical.x / dimension * Math.PI * 2 - Math.PI
      : rectangle.west;
    this._east = world.wraps
      ? (canonical.x + 1) / dimension * Math.PI * 2 - Math.PI
      : rectangle.east;
    this.centerLongitude = world.wraps
      ? (this._west + this._east) / 2
      : Rectangle.center(rectangle).longitude;
    const mercator = world.descriptor.kind === 'mercator';
    this._north = mercator
      ? Math.atan(Math.sinh(Math.PI * (1 - 2 * canonical.y / dimension)))
      : rectangle.north;
    this._south = mercator
      ? Math.atan(Math.sinh(Math.PI * (1 - 2 * (canonical.y + 1) / dimension)))
      : rectangle.south;
    this._mode = world.separable
      ? 'rectangle'
      : crsCornersClip(world, canonical)
        ? 'crs'
        : 'none';
    // Planar planes keep their normals for rectangles; projection updates set
    // their offsets, or both for CRS edges. Unclipped tiles always pass.
    this._planarPlanes = this._mode === 'none'
      ? [
          new Cartesian4(0, 0, 0, 1),
          new Cartesian4(0, 0, 0, -1),
          new Cartesian4(0, 0, 0, 1),
          new Cartesian4(0, 0, 0, -1),
        ]
      : [
          new Cartesian4(0, 1, 0, 0),
          new Cartesian4(0, 1, 0, 0),
          new Cartesian4(0, 0, 1, 0),
          new Cartesian4(0, 0, 1, 0),
        ];
    if (this._mode === 'rectangle') {
      // Separable worlds span the same longitudes per tile column as Mercator.
      this._longitudePlanes = canonical.z === 1
        ? [
            new Cartesian4(0, canonical.x === 0
              ? -1
              : 1, 0, 0),
            new Cartesian4(canonical.x === 0
              ? 1
              : -1, 0, 0, 0),
          ]
        : [
            this._longitudePlane(canonical.x, dimension),
            this._longitudePlane(canonical.x + 1, dimension),
          ];
    }
    else {
      const point = (u: number, v: number) => {
        const { lng, lat } = world.lngLatFromWorld((canonical.x + u) / dimension, (canonical.y + v) / dimension);
        return Cartographic.fromDegrees(lng, lat);
      };
      const points = this._crsPoints = [
        point(0, 0),
        point(1, 0),
        point(1, 1),
        point(0, 1),
        point(0.5, 0.5),
      ];
      const [northWest, northEast, southEast, southWest, center] = points.map(cartographic => Cartographic.toCartesian(cartographic, Ellipsoid.WGS84));
      this._longitudePlanes = [
        greatCirclePlane(southWest, northWest, center, 1),
        greatCirclePlane(southEast, northEast, center, -1),
      ];
      this._latitudePlanes = [
        greatCirclePlane(southWest, southEast, center, 1),
        greatCirclePlane(northWest, northEast, center, -1),
      ];
    }
    this._origins = [this._south, this._north].map(latitude => Cartesian3.fromRadians(0, latitude, 0, Ellipsoid.WGS84));
    this._shapes = [this._south, this._north].map((latitude, index) => new Cartesian4(
      1,
      0,
      this._origins[index].x,
      Math.tan(latitude),
    ));
    // The first and last rows of ground reach the poles, or Mercator's polar
    // caps continue them there; neither has a latitude edge to clip.
    const edges = this._mode === 'crs'
      ? new Cartesian4(3, 0, 0, 0)
      : this._mode === 'none'
        ? new Cartesian4(0, 0, 0, 0)
        : new Cartesian4(canonical.z === 1
            ? 2
            : canonical.z > 0
              ? 1
              : 0, canonical.z > 1
            ? 1
            : 0, canonical.y < world.rows(canonical.z) - 1
            ? 1
            : 0, canonical.y > 0
            ? 1
            : 0);
    Matrix4.setColumn(this._packedPlanes, 2, edges, this._packedPlanes);
    const packed = (matrix: Matrix4) => () => {
      if (this._uniformState.frameState?.morphTime === 0)
        return Matrix4.IDENTITY;
      this._updateGlobe();
      return matrix;
    };
    this.uniforms = {
      u_line_clip_planes: packed(this._packedPlanes),
      u_line_clip_latitudes: packed(this._packedLatitudes),
      // Match the shader's morph branches at draw time. A constant
      // matrix also avoids uploading unused planar edges on every 3D tile.
      u_line_clip_planar: () => this._uniformState.frameState?.morphTime === 1
        ? Matrix4.IDENTITY
        : this._planarClip(),
      u_surface_globe_camera: () => {
        this._updateGlobe();
        return this._globeCamera;
      },
    };
  }

  bind(frame: RenderFrameState): UniformMap {
    this._uniformState = (frame.context as unknown as { uniformState: ClipUniformState }).uniformState;
    this._projection = frame.mapProjection;
    return this.uniforms;
  }

  private _longitudePlane(edge: number, dimension: number): Cartesian4 {
    const index = edge % dimension;
    // Canonical edges share one angle, including +/-pi. Quadrants use exact
    // axes so a zero-distance pixel gets one owner at longitude 0 and 180.
    if (index === 0)
      return new Cartesian4(0, -1, 0, 0);
    if (index === dimension / 4)
      return new Cartesian4(1, 0, 0, 0);
    if (index === dimension / 2)
      return new Cartesian4(0, 1, 0, 0);
    if (index === dimension * 3 / 4)
      return new Cartesian4(-1, 0, 0, 0);
    const longitude = index / dimension * Math.PI * 2 - Math.PI;
    return new Cartesian4(-Math.sin(longitude), Math.cos(longitude), 0, 0);
  }

  // Cesium may change the actual view for a second viewport after
  // tileset.update. Keep the two projections independent during morphs.
  private _planarClip(): Matrix4 {
    const view = this._uniformState.view;
    if (this._projectedWith === this._projection && Matrix4.equals(this._planarView, view))
      return this._packedPlanar;
    if (this._mode !== 'none' && this._projectedWith !== this._projection) {
      const projection = this._projection!;
      if (this._crsPoints) {
        const [northWest, northEast, southEast, southWest, center] = this._crsPoints.map(cartographic => projection.project(cartographic));
        projectedEdgePlane(southWest, northWest, center, 1, this._planarPlanes[0]);
        projectedEdgePlane(southEast, northEast, center, -1, this._planarPlanes[1]);
        projectedEdgePlane(southWest, southEast, center, 1, this._planarPlanes[2]);
        projectedEdgePlane(northWest, northEast, center, -1, this._planarPlanes[3]);
      }
      else {
        const northWest = projection.project(new Cartographic(this._west, this._north));
        const southEast = projection.project(new Cartographic(this._east, this._south));
        this._planarPlanes[0].w = -northWest.x;
        this._planarPlanes[1].w = -southEast.x;
        this._planarPlanes[2].w = -southEast.y;
        this._planarPlanes[3].w = -northWest.y;
      }
      this._projectedWith = projection;
    }
    Matrix4.clone(view, this._planarView);
    this._packPlanes(view, this._planarPlanes, this._packedPlanar);
    return this._packedPlanar;
  }

  private _packPlanes(view: Matrix4, planes: readonly Cartesian4[], matrix: Matrix4): void {
    const target = this._eyePlane;
    for (let index = 0; index < planes.length; index++) {
      const plane = planes[index];
      target.x = view[0] * plane.x + view[4] * plane.y + view[8] * plane.z;
      target.y = view[1] * plane.x + view[5] * plane.y + view[9] * plane.z;
      target.z = view[2] * plane.x + view[6] * plane.y + view[10] * plane.z;
      target.w = plane.w - target.x * view[12] - target.y * view[13] - target.z * view[14];
      Matrix4.setColumn(matrix, index, target, matrix);
    }
  }

  private _updateGlobe(): void {
    const view = this._uniformState.view;
    if (Matrix4.equals(this._view, view))
      return;
    Matrix4.clone(view, this._view);
    this._packPlanes(view, this._longitudePlanes, this._packedPlanes);
    // A latitude boundary has the same shape at every longitude. Choose
    // the camera meridian to keep its eye-space origin near low-altitude
    // fragments, including those in wide tiles at small zoom levels.
    const cameraX = -(view[0] * view[12] + view[1] * view[13] + view[2] * view[14]);
    const cameraY = -(view[4] * view[12] + view[5] * view[13] + view[6] * view[14]);
    const cameraZ = -(view[8] * view[12] + view[9] * view[13] + view[10] * view[14]);
    const inverseRadii = this._uniformState.ellipsoid.oneOverRadii;
    const camera = this._globeCamera;
    camera.x = cameraX * inverseRadii.x;
    camera.y = cameraY * inverseRadii.y;
    camera.z = cameraZ * inverseRadii.z;
    // Compute the limb in double precision before upload: subtracting 1
    // in the shader loses sub-metre camera heights near the surface.
    camera.w = camera.x * camera.x + camera.y * camera.y + camera.z * camera.z - 1;
    if (this._latitudePlanes) {
      this._packPlanes(view, this._latitudePlanes, this._packedLatitudes);
      return;
    }
    const longitude = Math.atan2(cameraY, cameraX);
    const cosine = Math.cos(longitude);
    const sine = Math.sin(longitude);
    for (let index = 0; index < this._origins.length; index++) {
      const shape = this._shapes[index];
      shape.x = cosine;
      shape.y = sine;
      this._origins[index].x = shape.z * cosine;
      this._origins[index].y = shape.z * sine;
      const origin = Matrix4.multiplyByPoint(view, this._origins[index], this._eyeOrigin);
      this._originColumn.x = origin.x;
      this._originColumn.y = origin.y;
      this._originColumn.z = origin.z;
      Matrix4.setColumn(this._packedLatitudes, index, this._originColumn, this._packedLatitudes);
      Matrix4.setColumn(this._packedLatitudes, index + 2, shape, this._packedLatitudes);
    }
  }
}
