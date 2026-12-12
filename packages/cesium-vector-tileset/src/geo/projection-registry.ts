import type { ProjectionSpecification } from '@maplibre/maplibre-gl-style-spec';
import type { CRS, WorldCoordinateHelper } from './world-coordinate-helper';
import { warnOnce } from '../util/errors';
import { CRSWorld, geographicWorld, mercatorWorld } from './world-coordinate-helper';

/** Built-in names. Names without a colon are MapLibre's own render projections. */
const builtInProjections = new Map<string, WorldCoordinateHelper>([
  [geographicWorld.name, geographicWorld],
]);

/** MapLibre render projections. Cesium owns rendering, and their tiles are all Web Mercator. */
const mercatorProjectionTypes = new Set(['mercator', 'globe', 'vertical-perspective']);

const registeredProjections = new Map<string, WorldCoordinateHelper>();

/**
 * Registers a planar CRS so a style's `projection.type` can name it. A style
 * resolves the name when it loads; later removal does not affect it.
 * @throws Error if the name has no colon, is already registered or built in,
 * or if the tile matrix set or definition is unusable
 */
export function addProjection(crs: CRS): void {
  if (!crs.name.includes(':'))
    throw new Error(`The projection name "${crs.name}" needs a colon, like "EPSG:4547": names without one are reserved for built-in projections.`);
  if (builtInProjections.has(crs.name) || registeredProjections.has(crs.name))
    throw new Error(`A projection called "${crs.name}" already exists.`);
  if (!(crs.tileMatrixSet.extentAtZoom0 > 0) || !crs.tileMatrixSet.origin.every(Number.isFinite))
    throw new Error(`The projection "${crs.name}" needs a finite tileMatrixSet origin and an extentAtZoom0 greater than zero.`);
  if (typeof crs.definition !== 'string' || crs.definition.length === 0)
    throw new Error(`The projection "${crs.name}" needs a definition: workers rebuild its converter from that PROJ string or WKT.`);
  registeredProjections.set(crs.name, new CRSWorld(crs));
}

/**
 * Removes a projection registered with {@link addProjection}. Tilesets that
 * already loaded a style naming it keep working.
 * @throws Error if the name is built in
 */
export function removeProjection(name: string): void {
  if (builtInProjections.has(name) || mercatorProjectionTypes.has(name))
    throw new Error(`The projection "${name}" is built in and cannot be removed.`);
  registeredProjections.delete(name);
}

function worldForName(name: string): WorldCoordinateHelper | undefined {
  if (mercatorProjectionTypes.has(name))
    return mercatorWorld;
  return builtInProjections.get(name) ?? registeredProjections.get(name);
}

/**
 * The world a style's tiles are cut in. As in MapLibre 6.22, a CRS works only
 * as a plain name: a projection expression is a transition between MapLibre
 * render projections, whose tiles are all Web Mercator, so one naming a CRS
 * warns and falls back to Web Mercator. A `loaded` world stays selected by its
 * name after `removeProjection`.
 * @throws Error for a plain name that is neither built in nor registered
 */
export function worldForStyleProjection(projection: ProjectionSpecification | undefined, loaded?: WorldCoordinateHelper): WorldCoordinateHelper {
  const type = projection?.type;
  if (type === undefined)
    return mercatorWorld;
  if (typeof type !== 'string') {
    const crsName = (type as unknown[]).flat(Infinity).find((item): item is string => typeof item === 'string'
      && (item === loaded?.name || worldForName(item) !== undefined)
      && !mercatorProjectionTypes.has(item));
    if (crsName !== undefined)
      warnOnce(`Projection expressions cannot use the projection "${crsName}", which only works as a plain name. Falling back to the Web Mercator tile grid.`);
    return mercatorWorld;
  }
  const world = type === loaded?.name
    ? loaded
    : worldForName(type);
  if (!world)
    throw new Error(`The style projection "${type}" is not registered. Register it with CesiumVectorTileset.addProjection before loading the style.`);
  return world;
}
