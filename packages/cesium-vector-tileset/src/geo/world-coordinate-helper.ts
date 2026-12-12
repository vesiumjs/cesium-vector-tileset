import { Rectangle, WebMercatorTilingScheme } from 'cesium';
import { latFromMercatorY, lngFromMercatorX, mercatorXfromLng, mercatorYfromLat } from './mercator-coordinate';

/**
 * A square, power-of-two quad tile matrix set over a planar CRS: tile 0/0/0 is
 * the square of side `extentAtZoom0` whose top-left corner is `origin`, and
 * every zoom level splits each tile in four. Same shape as MapLibre 6.22.
 */
export interface TileMatrixSet {
  /** CRS coordinates of the top-left corner of tile 0/0/0 (min x, max y), in `projection.forward` order. */
  origin: [number, number];
  /** Width (= height) of tile 0/0/0 in CRS units. */
  extentAtZoom0: number;
}

/**
 * A planar coordinate reference system with the quad tile grid its tiles are
 * cut in, registered with `CesiumVectorTileset.addProjection`. Same shape as
 * MapLibre 6.22's `CRS`, except that `definition` is required: every vector
 * tile and GeoJSON source is converted in the workers, where `projection`
 * cannot go, so they rebuild the converter from this string with proj4.
 */
export interface CRS {
  /** Name used in the style's `projection.type`; it must contain a colon, such as `'EPSG:4547'`. */
  name: string;
  /** lng/lat degrees to CRS coordinates and back, the shape of a proj4 converter. */
  projection: {
    forward: (position: number[]) => number[];
    inverse: (position: number[]) => number[] | null;
  };
  tileMatrixSet: TileMatrixSet;
  /** The same CRS as a PROJ string or WKT that proj4 accepts. */
  definition: string;
}

/** A canonical tile position, without the world it is cut in. */
export interface TileSquare {
  z: number;
  x: number;
  y: number;
}

/** The plain-data identity of a world, sent to workers that rebuild its helper. */
export type WorldDescriptor
  = | { kind: 'mercator' }
    | { kind: 'geographic' }
    | { kind: 'crs'; name: string; definition: string; tileMatrixSet: TileMatrixSet };

/**
 * Maps between lng/lat and the 0..1 world square that a source's tile quad
 * tree subdivides (MapLibre's `WorldCoordinateHelper`). World x grows east and
 * y grows south; tile z/x/y covers `[x, x + 1] / 2^z` by `[y, y + 1] / 2^z`.
 *
 * Style zoom and every pixel measure stay in Web Mercator, as in MapLibre.
 * Only tile selection and tile placement go through this helper.
 */
export interface WorldCoordinateHelper {
  /** `'mercator'`, `'EPSG:4326'` or the registered CRS name. */
  readonly name: string;
  readonly descriptor: WorldDescriptor;
  readonly tileMatrixSet: TileMatrixSet;
  /** World x repeats every unit with longitude, so tiles have world copies. */
  readonly wraps: boolean;
  /** World x depends on longitude alone and y on latitude alone: tiles are lng/lat rectangles. */
  readonly separable: boolean;
  /** The edge rows stop short of the poles, and globe meshes add MapLibre's polar caps there. */
  readonly polarCaps: boolean;
  /** lng/lat in degrees to world coordinates. Wrapping worlds keep x unwrapped. */
  worldFromLngLat: (lng: number, lat: number) => { x: number; y: number };
  /**
   * World coordinates to lng/lat in degrees. Wrapping worlds keep lng
   * unwrapped. `tile` names the canonical tile a per-vertex caller converts,
   * so that a CRS can check the tile's domain once instead of every position.
   */
  lngLatFromWorld: (x: number, y: number, tile?: TileSquare) => { lng: number; lat: number };
  /** Whether a world position has a lng/lat of its own, which past the edge of a CRS's domain it does not. */
  hasLngLat: (x: number, y: number) => boolean;
  /** World units per Web Mercator world unit, measured eastwards at a location. */
  mercatorScale: (lng: number, lat: number) => number;
  /**
   * The latitudes, `[south, north]`, that GeoJSON is clamped into before it is
   * tiled in this world, because the projection cannot place what lies past them.
   */
  readonly latitudeRange: readonly [number, number];
  /** Rows of tiles that hold any ground at a zoom level; rows below them are never requested. */
  rows: (z: number) => number;
  /** The lng/lat rectangle, in radians, that encloses a canonical tile. */
  tileRectangle: (z: number, x: number, y: number) => Rectangle;
}

const mercatorTilingScheme = new WebMercatorTilingScheme();

/** WGS84 spherical radius used by EPSG:3857 metres. */
const EPSG3857_RADIUS = 6378137;

class MercatorWorld implements WorldCoordinateHelper {
  readonly name = 'mercator';
  readonly descriptor = { kind: 'mercator' } as const;
  readonly tileMatrixSet: TileMatrixSet = {
    origin: [-Math.PI * EPSG3857_RADIUS, Math.PI * EPSG3857_RADIUS],
    extentAtZoom0: 2 * Math.PI * EPSG3857_RADIUS,
  };

  readonly wraps = true;
  readonly separable = true;
  readonly polarCaps = true;
  readonly latitudeRange = [-85.051129, 85.051129] as const;

  worldFromLngLat(lng: number, lat: number): { x: number; y: number } {
    return {
      x: mercatorXfromLng(lng),
      y: mercatorYfromLat(lat),
    };
  }

  lngLatFromWorld(x: number, y: number): { lng: number; lat: number } {
    return {
      lng: lngFromMercatorX(x),
      lat: latFromMercatorY(y),
    };
  }

  hasLngLat(): boolean {
    return true;
  }

  mercatorScale(): number {
    return 1;
  }

  rows(z: number): number {
    return 2 ** z;
  }

  tileRectangle(z: number, x: number, y: number): Rectangle {
    return mercatorTilingScheme.tileXYToRectangle(x, y, z);
  }
}

/**
 * EPSG:4326 as a square grid: tile 0/0/0 spans lng -180..180 and lat
 * 90..-270, so the usual 2x1 plate carrée level 0 is zoom 1 here and the lower
 * half of every level lies past the south pole. This is how a MapLibre 6.22
 * `tileMatrixSet` can express it, `{origin: [-180, 90], extentAtZoom0: 360}`.
 */
class GeographicWorld implements WorldCoordinateHelper {
  readonly name = 'EPSG:4326';
  readonly descriptor = { kind: 'geographic' } as const;
  readonly tileMatrixSet: TileMatrixSet = {
    origin: [-180, 90],
    extentAtZoom0: 360,
  };

  readonly wraps = true;
  readonly separable = true;
  readonly polarCaps = false;
  readonly latitudeRange = [-90, 90] as const;

  worldFromLngLat(lng: number, lat: number): { x: number; y: number } {
    return { x: (lng + 180) / 360, y: (90 - lat) / 360 };
  }

  lngLatFromWorld(x: number, y: number): { lng: number; lat: number } {
    // Buffered tile content past the poles folds back onto them.
    return {
      lng: x * 360 - 180,
      lat: Math.max(-90, Math.min(90, 90 - y * 360)),
    };
  }

  hasLngLat(_x: number, y: number): boolean {
    return y >= 0 && y <= 0.5;
  }

  mercatorScale(): number {
    // Both worlds span 360 degrees of longitude per unit.
    return 1;
  }

  rows(z: number): number {
    return Math.max(1, 2 ** (z - 1));
  }

  tileRectangle(z: number, x: number, y: number): Rectangle {
    const size = Math.PI * 2 / 2 ** z;
    const north = Math.PI / 2 - y * size;
    return new Rectangle(x * size - Math.PI, Math.max(-Math.PI / 2, north - size), (x + 1) * size - Math.PI, north);
  }
}

/** How far `forward` may move an inverse from its position, as a fraction of the zoom 0 extent. */
const ROUND_TRIP_TOLERANCE = 1e-3;
/** Halvings of the line to the world centre when searching the last position with an answer. */
const EDGE_SEARCH_STEPS = 30;
/** Edge samples per side when bounding a curved CRS tile in lng/lat. */
const RECTANGLE_EDGE_SAMPLES = 8;
/** Samples per side of a tile whose every sample must round-trip before its positions skip the round trip. */
const TILE_DOMAIN_SAMPLES = 4;
/** Tiles whose domain check a CRS world remembers; the check is cheap to redo past it. */
const MAX_TILE_DOMAIN_ENTRIES = 4096;
/** Longitude step, in degrees, for the local scale of a CRS. */
const SCALE_STEP = 1e-4;
/**
 * How many times its stretch at the centre of the tile matrix set a CRS may
 * stretch the meridian before GeoJSON stops being placed there (MapLibre 6.22).
 */
const MAX_MERIDIAN_STRETCH = 10;

/**
 * A registered planar CRS. The square is bounded: no world copies, and no
 * latitude clamp, as in MapLibre 6.22's `CRSWorldCoordinateHelper`.
 */
export class CRSWorld implements WorldCoordinateHelper {
  readonly name: string;
  readonly descriptor: WorldDescriptor;
  readonly tileMatrixSet: TileMatrixSet;
  readonly wraps = false;
  readonly separable = false;
  readonly polarCaps = false;
  private readonly _projection: CRS['projection'];
  private _latitudeRange: [number, number] | undefined;
  /** Whether every sample of a tile, by `z/x/y`, round-trips; see {@link lngLatFromWorld}. */
  private readonly _tileDomain = new Map<string, boolean>();
  /** The last tile checked, by object: per-vertex callers pass one tile object for many positions. */
  private _lastTile: { tile: TileSquare; inside: boolean } | undefined;

  constructor(crs: Pick<CRS, 'name' | 'projection' | 'tileMatrixSet' | 'definition'>) {
    this.name = crs.name;
    this.tileMatrixSet = crs.tileMatrixSet;
    this._projection = crs.projection;
    this.descriptor = {
      kind: 'crs',
      name: crs.name,
      definition: crs.definition,
      tileMatrixSet: crs.tileMatrixSet,
    };
  }

  worldFromLngLat(lng: number, lat: number): { x: number; y: number } {
    const [crsX, crsY] = this._projection.forward([lng, lat]);
    const { origin: [originX, originY], extentAtZoom0: extent } = this.tileMatrixSet;
    return { x: (crsX - originX) / extent, y: (originY - crsY) / extent };
  }

  /**
   * A position without an answer, such as the buffer of an edge tile or the
   * space around a world projection, uses the nearest position inside the
   * square, then the last position with an answer towards its centre, then,
   * for a converter that never leads back within the tolerance, the
   * converter's own finite answer.
   *
   * The round trip through `forward` costs as much as the inverse itself.
   * Inside a `tile` whose grid of samples all round-trip, the domain edge
   * does not pass through the tile, and the inverse alone answers.
   */
  lngLatFromWorld(x: number, y: number, tile?: TileSquare): { lng: number; lat: number } {
    if (tile && this._insideCheckedTile(x, y, tile)) {
      const position = this._finiteInverse(x, y);
      if (position) {
        return {
          lng: position[0],
          lat: Math.max(-90, Math.min(90, position[1])),
        };
      }
    }
    const insideX = Math.max(0, Math.min(1, x));
    const insideY = Math.max(0, Math.min(1, y));
    const position = this._inverse(x, y) ?? this._inverse(insideX, insideY) ?? this._inverseTowardCenter(insideX, insideY) ?? this._finiteInverse(insideX, insideY);
    if (!position)
      throw new Error(`The inverse of the projection "${this.name}" has no answer inside its tile matrix set.`);
    return {
      lng: position[0],
      lat: Math.max(-90, Math.min(90, position[1])),
    };
  }

  hasLngLat(x: number, y: number): boolean {
    const position = this._inverse(x, y);
    return position !== null && Math.abs(position[1]) <= 90;
  }

  mercatorScale(lng: number, lat: number): number {
    const from = this.worldFromLngLat(lng, lat);
    const to = this.worldFromLngLat(lng + SCALE_STEP, lat);
    return Math.hypot(to.x - from.x, to.y - from.y) / (SCALE_STEP / 360);
  }

  /**
   * Latitudes from the centre of the tile matrix set towards each pole up to
   * which the meridian stretches less than {@link MAX_MERIDIAN_STRETCH} times
   * as much as at the centre, such as short of the far pole of a polar projection.
   */
  get latitudeRange(): [number, number] {
    this._latitudeRange ??= [
      this._latitudeLimit(-90),
      this._latitudeLimit(90),
    ];
    return this._latitudeRange;
  }

  rows(z: number): number {
    return 2 ** z;
  }

  /**
   * CRS tile edges are curves in lng/lat; the rectangle bounds samples along
   * them, and the whole longitude range when the tile contains a pole.
   */
  tileRectangle(z: number, x: number, y: number): Rectangle {
    const size = 1 / 2 ** z;
    const lngs: number[] = [];
    let south = 90;
    let north = -90;
    for (let side = 0; side < 4; side++) {
      for (let step = 0; step < RECTANGLE_EDGE_SAMPLES; step++) {
        const t = step / RECTANGLE_EDGE_SAMPLES;
        const [u, v] = side === 0
          ? [t, 0]
          : side === 1
            ? [1, t]
            : side === 2
              ? [1 - t, 1]
              : [0, 1 - t];
        const { lng, lat } = this.lngLatFromWorld((x + u) * size, (y + v) * size);
        lngs.push(lng);
        south = Math.min(south, lat);
        north = Math.max(north, lat);
      }
    }
    const containsPole = (lat: number) => {
      const pole = this.worldFromLngLat(0, lat);
      return pole.x >= x * size && pole.x <= (x + 1) * size && pole.y >= y * size && pole.y <= (y + 1) * size;
    };
    const northPole = containsPole(90);
    const southPole = containsPole(-90);
    if (northPole || southPole) {
      return Rectangle.fromDegrees(-180, southPole
        ? -90
        : south, 180, northPole ? 90 : north);
    }
    let west = Math.min(...lngs);
    let east = Math.max(...lngs);
    if (east - west > 180) {
      // Samples on both sides of the antimeridian: measure them east of it.
      const shifted = lngs.map(lng => lng < 0
        ? lng + 360
        : lng);
      west = Math.min(...shifted);
      east = Math.max(...shifted) - 360;
    }
    return Rectangle.fromDegrees(west, south, east, north);
  }

  /** Whether a position lies in `tile` and the whole tile is inside the domain of the inverse. */
  private _insideCheckedTile(x: number, y: number, tile: TileSquare): boolean {
    const dimension = 2 ** tile.z;
    const u = x * dimension - tile.x;
    const v = y * dimension - tile.y;
    // Buffered positions past the tile edge may leave the domain the samples cover.
    if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1))
      return false;
    if (this._lastTile?.tile === tile)
      return this._lastTile.inside;
    const key = `${tile.z}/${tile.x}/${tile.y}`;
    let inside = this._tileDomain.get(key);
    if (inside === undefined) {
      inside = true;
      for (let column = 0; column <= TILE_DOMAIN_SAMPLES && inside; column++) {
        for (let row = 0; row <= TILE_DOMAIN_SAMPLES && inside; row++) {
          const position = this._inverse(
            (tile.x + column / TILE_DOMAIN_SAMPLES) / dimension,
            (tile.y + row / TILE_DOMAIN_SAMPLES) / dimension,
          );
          inside = position !== null && Math.abs(position[1]) <= 90;
        }
      }
      if (this._tileDomain.size >= MAX_TILE_DOMAIN_ENTRIES)
        this._tileDomain.clear();
      this._tileDomain.set(key, inside);
    }
    this._lastTile = { tile, inside };
    return inside;
  }

  /**
   * The inverse at a world position, or `null` without a finite answer that
   * `forward` takes back to the position, as proj4 gives past the edge of a
   * world projection.
   */
  private _inverse(x: number, y: number): number[] | null {
    const position = this._finiteInverse(x, y);
    if (!position)
      return null;
    const { origin: [originX, originY], extentAtZoom0: extent } = this.tileMatrixSet;
    const [forwardX, forwardY] = this._projection.forward(position);
    return Math.hypot(forwardX - (originX + x * extent), forwardY - (originY - y * extent)) <= ROUND_TRIP_TOLERANCE * extent
      ? position
      : null;
  }

  /**
   * The converter's own inverse at a world position, or `null` where it gives
   * `null`, a value that is not finite or an error, as proj4 does past the
   * edge of some projections. Unlike {@link _inverse} it skips the round trip,
   * so it is the last answer for a converter that never leads back within
   * {@link ROUND_TRIP_TOLERANCE}.
   */
  private _finiteInverse(x: number, y: number): number[] | null {
    const { origin: [originX, originY], extentAtZoom0: extent } = this.tileMatrixSet;
    let position: number[] | null;
    try {
      position = this._projection.inverse([originX + x * extent, originY - y * extent]);
    }
    catch {
      return null;
    }
    return position && Number.isFinite(position[0]) && Number.isFinite(position[1])
      ? position
      : null;
  }

  /**
   * Walks the meridian through the centre a degree at a time towards `pole`.
   */
  private _latitudeLimit(pole: number): number {
    const center = this.lngLatFromWorld(0.5, 0.5);
    const maxStretch = MAX_MERIDIAN_STRETCH * this._meridianStretch(center.lng, center.lat);
    if (!(maxStretch > 0))
      return pole;
    const step = Math.sign(pole - center.lat);
    for (let lat = center.lat; Math.abs(pole - lat) > 1; lat += step) {
      if (!(this._meridianStretch(center.lng, lat + step) <= maxStretch))
        return lat;
    }
    return pole;
  }

  /**
   * CRS distance between a position and the one a hundredth of a degree from it towards the equator.
   */
  private _meridianStretch(lng: number, lat: number): number {
    const [x, y] = this._projection.forward([lng, lat]);
    const [towardX, towardY] = this._projection.forward([
      lng,
      lat >= 0
        ? lat - 0.01
        : lat + 0.01,
    ]);
    return Math.hypot(towardX - x, towardY - y);
  }

  private _inverseTowardCenter(x: number, y: number): number[] | null {
    let answered = 0;
    let unanswered = 1;
    for (let step = 0; step < EDGE_SEARCH_STEPS; step++) {
      const fraction = (answered + unanswered) / 2;
      if (this._inverse(0.5 + (x - 0.5) * fraction, 0.5 + (y - 0.5) * fraction))
        answered = fraction;
      else
        unanswered = fraction;
    }
    return this._inverse(0.5 + (x - 0.5) * answered, 0.5 + (y - 0.5) * answered);
  }
}

/** The world of every style without a registered projection. */
export const mercatorWorld: WorldCoordinateHelper = new MercatorWorld();

/** The built-in `'EPSG:4326'` world. */
export const geographicWorld: WorldCoordinateHelper = new GeographicWorld();
