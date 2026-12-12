import type { SourceTileLod } from '../source-tile-lod';
/* eslint-disable antfu/no-import-node-modules-by-path -- Independent pinned primary-source oracle; MapLibre does not export these source APIs. */
import { createCameraContext } from '../../../../../../node_modules/maplibre-gl/src/camera/camera_context';
import { resize, setBearing, setCenter, setFov, setPitch, setRoll, setZoom } from '../../../../../../node_modules/maplibre-gl/src/camera/camera_updates';
import { projectCamera } from '../../../../../../node_modules/maplibre-gl/src/camera/project_camera';
import { LngLat } from '../../../../../../node_modules/maplibre-gl/src/geo/lng_lat';
import { MercatorCoordinate } from '../../../../../../node_modules/maplibre-gl/src/geo/mercator_coordinate';
import { getCoveringTilesDetailsProvider } from '../../../../../../node_modules/maplibre-gl/src/geo/projection/covering_tiles_details_provider_factory';
import { cameraMercatorCoordinate } from '../../../../../../node_modules/maplibre-gl/src/geo/projection/mercator_utils';
import { createCameraViewState } from '../../../../../../node_modules/maplibre-gl/src/store/camera_view_state';
/* eslint-enable antfu/no-import-node-modules-by-path */

type SourceLodCamera = NonNullable<ConstructorParameters<typeof SourceTileLod>[0]>;

interface MapLibreCameraOptions {
  width: number;
  height: number;
  zoom: number;
  /** Degrees. */
  center: [longitude: number, latitude: number];
  /** Degrees, like the public MapLibre camera options. */
  bearing?: number;
  pitch?: number;
  roll?: number;
  fov?: number;
}

/**
 * The installed MapLibre projected camera, built through its own camera state
 * updates so the oracle includes MapLibre's constraints.
 */
export function maplibreCamera(options: MapLibreCameraOptions) {
  const context = createCameraContext();
  let view = createCameraViewState({ maxZoom: 25, maxPitch: 85, renderWorldCopies: true });
  view = resize(view, context, options.width, options.height);
  if (options.fov !== undefined)
    view = setFov(view, options.fov);
  view = setZoom(view, context, options.zoom);
  view = setBearing(view, options.bearing ?? 0);
  view = setPitch(view, options.pitch ?? 0);
  view = setRoll(view, options.roll ?? 0);
  view = setCenter(view, context, new LngLat(...options.center));
  return {
    camera: projectCamera(view, context),
    context,
  };
}

/** The planar LOD camera MapLibre's coveringTiles evaluates for `camera`. */
export function maplibreLodCamera({ camera, context }: ReturnType<typeof maplibreCamera>): SourceLodCamera {
  const position = cameraMercatorCoordinate(camera, context.worldCoordinateHelper);
  const target = MercatorCoordinate.fromLngLat(camera.center);
  return {
    x: position.x,
    y: position.y,
    height: position.z,
    centerDistance: Math.hypot(position.x - target.x, position.y - target.y, position.z),
    fov: camera.fov * Math.PI / 180,
    variable: getCoveringTilesDetailsProvider(camera).allowVariableZoom(camera, { tileSize: 512 }),
    globe: false,
  };
}
