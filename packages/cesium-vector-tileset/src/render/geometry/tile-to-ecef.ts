import type { CanonicalTileID } from '../../tile/tile-id';
import { Cartesian3, Ellipsoid } from 'cesium';
import { EXTENT } from '../../data/extent';
import { mercatorXfromLng, mercatorYfromLat } from '../../geo/mercator-coordinate';

/** WGS84 dimensions shared with Cesium's explicit ellipsoid. */
export const WGS84_A = Ellipsoid.WGS84.radii.x;
export const WGS84_F = (WGS84_A - Ellipsoid.WGS84.radii.z) / WGS84_A;

type TileLocation
  = | { canonical: Pick<CanonicalTileID, 'z' | 'x' | 'y' | 'world'>; wrap?: number }
    | Pick<CanonicalTileID, 'z' | 'x' | 'y' | 'world'>;

/** Web Mercator stops at this latitude; points of other worlds past it meet its edge. */
const MERCATOR_MAX_LATITUDE = 85.051129;

/**
 * The world-square coordinate of a local point inside a tile, in the tile's
 * own world. 0 is the north-west corner of tile 0/0/0 and 1 the south-east.
 * Tile coordinates use the y-down convention of the vector tile spec.
 */
export function tileLocalToWorld(tileID: TileLocation, localX: number, localY: number): { x: number; y: number } {
  const canonical = 'canonical' in tileID
    ? tileID.canonical
    : tileID;
  const wrap = 'wrap' in tileID
    ? tileID.wrap ?? 0
    : 0;
  const worldSize = 2 ** canonical.z;
  // A bucket is built from the canonical tile, but a Cesium scene can display
  // an unwrapped world copy. Keep the wrap in the world coordinate instead
  // of placing every copy on top of the zero-wrap tile.
  return {
    x: (canonical.x + wrap * worldSize + localX / EXTENT) / worldSize,
    y: (canonical.y + localY / EXTENT) / worldSize,
  };
}

/** The canonical tile a local point converts in; world copies share it. */
function tileSquare(tileID: TileLocation): Pick<CanonicalTileID, 'z' | 'x' | 'y'> {
  return 'canonical' in tileID
    ? tileID.canonical
    : tileID;
}

/**
 * The Web Mercator fraction of a local point inside a tile, whatever world
 * the tile is cut in. Line extrusion and dash distances measure in it.
 */
export function tileLocalToMercatorFraction(tileID: TileLocation, localX: number, localY: number): { x: number; y: number } {
  const world = 'canonical' in tileID
    ? tileID.canonical.world
    : tileID.world;
  const point = tileLocalToWorld(tileID, localX, localY);
  if (world.descriptor.kind === 'mercator')
    return point;
  const { lng, lat } = world.lngLatFromWorld(point.x, point.y, tileSquare(tileID));
  return {
    x: mercatorXfromLng(lng),
    y: mercatorYfromLat(Math.max(-MERCATOR_MAX_LATITUDE, Math.min(MERCATOR_MAX_LATITUDE, lat))),
  };
}

/**
 * Stop positions that keep their longitude this far short of a pole, in
 * degrees (about 11 m). 2D and Columbus View draw a pole as a whole map edge,
 * but Cesium projects each ECEF vertex back to a cartographic point, where an
 * exact pole has no longitude: the top edge of an EPSG:4326 tile would
 * collapse into one point and shear the tile into a triangle, and a circle,
 * label or line vertex on it would jump to longitude 0. Web Mercator clamps
 * these rows to its ±85.05° edge.
 */
const POLE_LONGITUDE_LATITUDE = 89.9999;

/**
 * Convert a local point in a canonical tile to WGS84 lon/lat in radians.
 *
 * With `keepLongitude`, a point at a pole stops {@link POLE_LONGITUDE_LATITUDE}
 * short of it and keeps its longitude. Raster and fill meshes are built per
 * scene mode and pass it only for 2D and Columbus View, so their 3D meshes
 * still close at one pole vertex. Lines, circles, symbols and extrusions reuse
 * one ECEF buffer in every scene mode and always pass it.
 */
export function tileLocalToCartographic(tileID: TileLocation, localX: number, localY: number, keepLongitude = false): { lng: number; lat: number } {
  const world = 'canonical' in tileID
    ? tileID.canonical.world
    : tileID.world;
  // MapLibre reserves these signed-int16 coordinates for exact globe poles.
  // Treating them as ordinary Mercator values leaves a longitude-dependent
  // ring of near-pole vertices, which can open a visible crack at low zoom.
  if (world.polarCaps && localY === -32768) {
    return { lng: 0, lat: Math.PI / 2 };
  }
  if (world.polarCaps && localY === 32767) {
    return { lng: 0, lat: -Math.PI / 2 };
  }
  const { x, y } = tileLocalToWorld(tileID, localX, localY);
  const { lng, lat } = world.lngLatFromWorld(x, y, tileSquare(tileID));
  if (keepLongitude) {
    return {
      lng: lng * Math.PI / 180,
      lat: Math.max(-POLE_LONGITUDE_LATITUDE, Math.min(POLE_LONGITUDE_LATITUDE, lat)) * Math.PI / 180,
    };
  }
  // EPSG:4326 edge rows reach the poles at every longitude. Give the pole one
  // longitude, as Mercator's caps do: Native's longitude split cannot handle
  // triangles whose coincident pole vertices straddle the antimeridian.
  return {
    lng: Math.abs(lat) === 90
      ? 0
      : lng * Math.PI / 180,
    lat: lat * Math.PI / 180,
  };
}

/**
 * Convert a local point in a canonical tile to WGS84 ECEF coordinates
 * (meters on the ellipsoid surface). See {@link tileLocalToCartographic} for `keepLongitude`.
 */
export function tileLocalToWgs84Ecef(tileID: TileLocation, localX: number, localY: number, keepLongitude = false): { x: number; y: number; z: number } {
  const { lng, lat } = tileLocalToCartographic(tileID, localX, localY, keepLongitude);
  return Cartesian3.fromRadians(lng, lat, 0, Ellipsoid.WGS84);
}
