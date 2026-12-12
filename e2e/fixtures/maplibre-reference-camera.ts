import type { Map as MapLibre } from 'maplibre-gl';
import { MercatorCoordinate } from 'maplibre-gl';

/**
 * The fields the comparison fixtures read from MapLibre's internal projected camera
 * (`map._camera.projectedCamera`, MapLibre 6.19+, which replaced `map._camera.transform`).
 * Matrices map world pixels to clip space, as the former transform's did.
 */
export interface ReferenceCamera {
  projection: 'mercator' | 'vertical-perspective';
  center: { lng: number; lat: number };
  elevation: number;
  /** Degrees. */
  pitch: number;
  /** Degrees. */
  bearing: number;
  worldSize: number;
  pixelsPerMeter: number;
  cameraToCenterDistance: number;
  cameraPosition: ArrayLike<number>;
  projectionMatrix: ArrayLike<number>;
  modelViewProjectionMatrix: ArrayLike<number>;
  /** Mercator only: world pixels at an elevation to screen pixels. */
  pixelMatrix3D?: ArrayLike<number>;
}

type InternalProjectedCamera = ReferenceCamera | {
  projection: 'globe';
  globeness: number;
  mercator: ReferenceCamera;
  verticalPerspective: ReferenceCamera;
};

/**
 * The camera MapLibre actually draws with. A globe camera draws through its vertical
 * perspective until it has turned into mercator, as MapLibre's `renderedProjectedCamera`.
 */
export function referenceCamera(map: MapLibre): ReferenceCamera {
  const camera = (map as unknown as { _camera: { projectedCamera: InternalProjectedCamera } })._camera.projectedCamera;
  if (camera.projection !== 'globe')
    return camera;
  return camera.globeness > 0
    ? camera.verticalPerspective
    : camera.mercator;
}

/** MapLibre's `isGlobeRendering`. */
export function referenceIsGlobeRendering(map: MapLibre): boolean {
  return referenceCamera(map).projection === 'vertical-perspective';
}

/**
 * The camera position in mercator coordinates with its altitude in `z`, as MapLibre's
 * mercator `getCameraLngLat` and `getCameraAltitude` compute it from the center and rotation.
 */
export function referenceCameraMercator(camera: ReferenceCamera): MercatorCoordinate {
  const center = MercatorCoordinate.fromLngLat(camera.center, camera.elevation);
  const distance = camera.cameraToCenterDistance / camera.worldSize;
  const pitch = camera.pitch * Math.PI / 180;
  const bearing = camera.bearing * Math.PI / 180;
  const altitude = Math.cos(pitch) * camera.cameraToCenterDistance / camera.pixelsPerMeter + camera.elevation;
  const position = new MercatorCoordinate(
    center.x - distance * Math.sin(pitch) * Math.sin(bearing),
    center.y + distance * Math.sin(pitch) * Math.cos(bearing),
  );
  position.z = MercatorCoordinate.fromLngLat(camera.center, altitude).z;
  return position;
}

/** MapLibre's mercator `coordinatePoint`: a mercator coordinate at an elevation to screen pixels. */
export function referenceCoordinatePoint(camera: ReferenceCamera, coordinate: MercatorCoordinate, elevation: number, matrix: ArrayLike<number>): { x: number; y: number } {
  const x = coordinate.x * camera.worldSize;
  const y = coordinate.y * camera.worldSize;
  const w = matrix[3] * x + matrix[7] * y + matrix[11] * elevation + matrix[15];
  return {
    x: (matrix[0] * x + matrix[4] * y + matrix[8] * elevation + matrix[12]) / w,
    y: (matrix[1] * x + matrix[5] * y + matrix[9] * elevation + matrix[13]) / w,
  };
}
