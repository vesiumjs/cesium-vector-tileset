import type { WorldCoordinateHelper } from '../geo/world-coordinate-helper';

type PositionMapper = (position: GeoJSON.Position) => GeoJSON.Position;
type LineMapper = (line: GeoJSON.Position[]) => GeoJSON.Position[];

/**
 * Longitude step, in degrees, between the positions an edge along a clamped
 * latitude gets, so that it follows the parallel in the projection.
 */
const PARALLEL_STEP = 10;

/** geojson-vt leaves points outside its unit square out of a bounded world. */
const OUTSIDE_WORLD: GeoJSON.Position = [-1, -1];

function mapPositions<T extends GeoJSON.GeoJSON>(data: T, mapper: PositionMapper, lineMapper: LineMapper): T {
  switch (data.type) {
    case 'FeatureCollection':
      return {
        ...data,
        features: data.features.map(feature => mapPositions(feature, mapper, lineMapper)),
      };
    case 'Feature':
      return {
        ...data,
        geometry: data.geometry
          ? mapPositions(data.geometry, mapper, lineMapper)
          : data.geometry,
      };
    case 'GeometryCollection':
      return {
        ...data,
        geometries: data.geometries.map(geometry => mapPositions(geometry, mapper, lineMapper)),
      };
    case 'Point':
      return {
        ...data,
        coordinates: mapper(data.coordinates),
      };
    case 'MultiPoint':
      return {
        ...data,
        coordinates: data.coordinates.map(mapper),
      };
    case 'LineString':
      return {
        ...data,
        coordinates: lineMapper(data.coordinates),
      };
    case 'MultiLineString':
    case 'Polygon':
      return {
        ...data,
        coordinates: data.coordinates.map(lineMapper),
      };
    case 'MultiPolygon':
      return {
        ...data,
        coordinates: data.coordinates.map(polygon => polygon.map(lineMapper)),
      };
    default:
      return data;
  }
}

/**
 * Rewrites every lng/lat position to world-square coordinates, which
 * geojson-vt tiles with `coordinates: 'unitSquare'`, as MapLibre 6.21 does
 * for a custom CRS. Lines and rings past the world's latitude range move onto
 * it and follow it along the parallel. Points the CRS cannot place are left
 * out. Returns a new object; non-coordinate members are carried over.
 */
export function reprojectGeoJSONToWorld<T extends GeoJSON.GeoJSON>(data: T, world: WorldCoordinateHelper): T {
  const toWorld: PositionMapper = ([lng, lat, ...rest]) => {
    const { x, y } = world.worldFromLngLat(lng, lat);
    return [x, y, ...rest];
  };
  const toPoint: PositionMapper = (position) => {
    const projected = toWorld(position);
    return Number.isFinite(projected[0]) && Number.isFinite(projected[1])
      ? projected
      : OUTSIDE_WORLD;
  };
  const [south, north] = world.latitudeRange;
  if (south <= -90 && north >= 90)
    return mapPositions(data, toPoint, line => line.map(toWorld));
  const isLimit = (lat: number) => (lat === south && south > -90) || (lat === north && north < 90);
  return mapPositions(data, toPoint, (line) => {
    const clamped: GeoJSON.Position[] = [];
    let previousLng = 0;
    let previousLat = Number.NaN;
    for (const [lng, lat, ...rest] of line) {
      const clampedLat = Math.max(south, Math.min(north, lat));
      if (clampedLat === previousLat && isLimit(clampedLat)) {
        const steps = Math.ceil(Math.abs(lng - previousLng) / PARALLEL_STEP);
        for (let step = 1; step < steps; step++)
          clamped.push(toWorld([previousLng + (lng - previousLng) * step / steps, clampedLat]));
      }
      clamped.push(toWorld([lng, clampedLat, ...rest]));
      previousLng = lng;
      previousLat = clampedLat;
    }
    return clamped;
  });
}
