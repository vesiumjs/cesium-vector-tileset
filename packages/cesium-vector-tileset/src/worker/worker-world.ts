import type { WorldCoordinateHelper, WorldDescriptor } from '../geo/world-coordinate-helper';
import { CRSWorld, geographicWorld, mercatorWorld } from '../geo/world-coordinate-helper';

/** CRS worlds by their definition and grid; a style reloading its CRS reuses the converter. */
const crsWorlds = new Map<string, Promise<WorldCoordinateHelper>>();

/**
 * The world a request's tiles are cut in, rebuilt in this worker. A CRS loads
 * proj4 on first use: the main thread's converter is a function and cannot be
 * transferred, so the worker builds its own from the CRS definition.
 */
export function workerWorld(descriptor: WorldDescriptor): Promise<WorldCoordinateHelper> | WorldCoordinateHelper {
  switch (descriptor.kind) {
    case 'mercator':
      return mercatorWorld;
    case 'geographic':
      return geographicWorld;
    case 'crs': {
      const key = JSON.stringify([descriptor.definition, descriptor.tileMatrixSet]);
      let world = crsWorlds.get(key);
      if (!world) {
        world = import('proj4').then(({ default: proj4 }) => new CRSWorld({
          name: descriptor.name,
          definition: descriptor.definition,
          tileMatrixSet: descriptor.tileMatrixSet,
          projection: proj4(descriptor.definition),
        }));
        // Forget a definition proj4 rejects, so each request reports its own error.
        world.catch(() => crsWorlds.delete(key));
        crsWorlds.set(key, world);
      }
      return world;
    }
  }
}
