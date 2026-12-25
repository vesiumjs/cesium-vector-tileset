import type { OrthographicOffCenterFrustum } from 'cesium';
import type { Style } from '../../../style/style';
import { Cartesian3, Ellipsoid, Event, SceneMode, WebMercatorProjection, WebMercatorTilingScheme } from 'cesium';
import { describe, expect, it, vi } from 'vitest';
/* eslint-disable antfu/no-import-node-modules-by-path -- Independent pinned primary-source oracle; MapLibre does not export these source APIs. */
import { coveringTiles } from '../../../../../../node_modules/maplibre-gl/src/geo/projection/covering_tiles';
/* eslint-enable antfu/no-import-node-modules-by-path */
import { mercatorWorld } from '../../../geo/world-coordinate-helper';
import { GeoJSONSource } from '../../../source/geojson-source';
import { OverscaledTileID } from '../../../tile/tile-id';
import { Evented } from '../../../util/evented';
import { globeCameraFocus } from '../camera-focus';
import { globeVisibleTileIDs } from '../globe-covering';
import { planarCoveringForFrame, sourceTileLodForFrame, zoomForFrame } from '../render-frame';
import { SceneTileCovering } from '../scene-tile-covering';
import { sourceLodCamera, SourceTileLod } from '../source-tile-lod';
import { cameraFrame } from './camera-helper';
import { maplibreCamera, maplibreLodCamera } from './maplibre-camera-helper';

// Independent primary-source oracle: these are the recorded Shanghai poses,
// evaluated by the installed MapLibre coveringTiles, not a copy of its formula.
const poses: Array<{ pitch: number; roll?: number; zoom: number; center: [number, number] }> = [
  {
    pitch: 45,
    zoom: 15.122108990364378,
    center: [121.49636217711333, 31.237480592020166],
  },
  {
    pitch: 75,
    zoom: 13.669004805773977,
    center: [121.53297629301522, 31.268917513243924],
  },
  {
    pitch: 55,
    roll: 90,
    zoom: 14.819880187824133,
    center: [121.50208695657702, 31.24239796625697],
  },
];

describe('source perspective LOD', () => {
  it('reparses a real GeoJSON source at the MapLibre desired zoom without subdividing its terminal footprint', () => {
    const source = new GeoJSONSource('curve', {
      type: 'geojson',
      maxzoom: 13,
      data: { type: 'FeatureCollection', features: [] },
    }, {
      dispatcher: {
        getChannel: () => new Promise(() => {}),
      },
    } as unknown as Style, new (class extends Evented {})());
    const zoom = 19.425905933;
    const span = 2 * Math.PI * Ellipsoid.WGS84.maximumRadius * 1280 / (512 * 2 ** zoom);
    const frame = cameraFrame({
      mode: SceneMode.SCENE2D,
      projection: new WebMercatorProjection(),
      longitude: -0.1276,
      latitude: 51.5072,
      height: span,
    });
    const frustum = frame.camera.frustum as OrthographicOffCenterFrustum;
    frustum.right = span / 2;
    frustum.left = -span / 2;
    frustum.top = span * 800 / 1280 / 2;
    frustum.bottom = -frustum.top;
    const pyramid = {
      getSource: () => source,
      world: mercatorWorld,
    };
    const cache = new WeakMap();
    const { camera, context } = maplibreCamera({
      width: 1280,
      height: 800,
      zoom,
      center: [-0.1276, 51.5072],
    });
    const oracle = coveringTiles(camera, context.worldCoordinateHelper, {
      minzoom: source.minzoom,
      maxzoom: source.maxzoom,
      tileSize: source.tileSize,
      reparseOverscaled: source.reparseOverscaled,
    });
    expect(oracle.length).toBeGreaterThan(0);
    expect(zoomForFrame(pyramid, frame, cache)!.zoom).toBe(oracle[0].overscaledZ);
    const lod = sourceTileLodForFrame(pyramid, frame, cache, 4)!;
    expect(lod.maxZoom).toBe(13);
    for (const id of oracle) {
      const selected = lod.select(new OverscaledTileID(id.canonical.z, id.wrap, id.canonical.z, id.canonical.x, id.canonical.y, mercatorWorld))!;
      expect(selected.canonical.toString()).toBe(id.canonical.toString());
      expect(selected.overscaledZ).toBe(id.overscaledZ);
    }
    const covering = planarCoveringForFrame(pyramid, frame, cache, 4)!;
    expect(covering.idealTileIDs.map(id => id.canonical.toString()).sort()).toEqual(oracle.map(id => id.canonical.toString()).sort());
    expect(covering.idealTileIDs.every(id => id.overscaledZ === 19)).toBe(true);
    const id = oracle[0];
    const scheme = new WebMercatorTilingScheme();
    const globe = {
      _surface: {
        _tilesToRender: [
          {
            level: 13,
            x: id.canonical.x,
            y: id.canonical.y,
            rectangle: scheme.tileXYToRectangle(id.canonical.x, id.canonical.y, 13),
          },
        ],
      },
    };
    const globeIDs = globeVisibleTileIDs(globe, mercatorWorld, source.minzoom, 19, lod);
    expect(globeIDs).toHaveLength(1);
    expect(globeIDs[0].canonical.toString()).toBe(id.canonical.toString());
    expect(globeIDs[0].overscaledZ).toBe(19);
    expect(lod.allows(globeIDs[0])).toBe(true);
    expect(lod.allows(globeIDs[0].scaledTo(13))).toBe(false);
    source.reparseOverscaled = false;
    const capped = sourceTileLodForFrame(pyramid, frame, cache, 4)!;
    expect(capped.sameSelection(lod)).toBe(false);
    expect(zoomForFrame(pyramid, frame, cache)!.zoom).toBe(13);
    expect(planarCoveringForFrame(pyramid, frame, cache, 4)!.idealTileIDs.every(id => id.canonical.z === 13 && id.overscaledZ === 13)).toBe(true);
    expect(globeVisibleTileIDs(globe, mercatorWorld, source.minzoom, 19, capped)[0].overscaledZ).toBe(13);
  });

  it.each([51.5, 84.8])('uses projected world height for a real Columbus View camera at latitude %s', (latitude) => {
    const frame = cameraFrame({
      mode: SceneMode.COLUMBUS_VIEW,
      projection: new WebMercatorProjection(),
      latitude,
      height: 1800,
      pitch: -25 * Math.PI / 180,
      width: 1569,
      heightPixels: 906,
      fovY: 36.87511294314776 * Math.PI / 180,
    });
    const camera = sourceLodCamera(frame, frame.mapProjection, 1569, 906)!;
    // Native inverse projection of the center ray has sub-microdegree error.
    expect(Math.acos(camera.height / camera.centerDistance) * 180 / Math.PI).toBeCloseTo(65, 6);
    expect(camera.variable).toBe(true);
  });

  it('uses the actual rotated viewport for the variable perspective threshold', () => {
    const options = {
      mode: SceneMode.COLUMBUS_VIEW,
      projection: new WebMercatorProjection(),
      latitude: 51.5,
      height: 1800,
      pitch: -35 * Math.PI / 180,
      width: 1569,
      heightPixels: 906,
      fovY: 36.87511294314776 * Math.PI / 180,
    };
    const upright = cameraFrame(options);
    const rotated = cameraFrame({ ...options, roll: Math.PI / 2 });
    expect(sourceLodCamera(upright, upright.mapProjection, 1569, 906)!.variable).toBe(false);
    expect(sourceLodCamera(rotated, rotated.mapProjection, 1569, 906)!.variable).toBe(true);
  });

  it('uses the current sky style focus while retaining distance-based source detail', () => {
    const frame = cameraFrame({
      projection: new WebMercatorProjection(),
      longitude: 121.483,
      latitude: 31.226,
      height: 1800,
      heading: Math.PI / 4,
      pitch: -25 * Math.PI / 180,
      width: 1569,
      heightPixels: 906,
      fovY: 36.87511294314776 * Math.PI / 180,
    });
    const source = {
      type: 'vector',
      minzoom: 0,
      maxzoom: 24,
      tileSize: 512,
    };
    const pyramid = {
      getSource: () => source,
      world: mercatorWorld,
    };
    const cache = new WeakMap();
    const initial = zoomForFrame(pyramid, frame, cache)!;
    frame.camera.setView({
      orientation: { heading: Math.PI / 4, pitch: 5 * Math.PI / 180, roll: 0 },
    });
    expect(sourceLodCamera(frame, frame.mapProjection, 1569, 906)!.variable).toBe(true);
    const sky = sourceTileLodForFrame(pyramid, frame, cache, 0)!;
    const expected = globeCameraFocus(frame.camera, frame.mapProjection, 1569, 906)!;
    const current = zoomForFrame(pyramid, frame, cache)!;
    // Looking above the horizon keeps foreground roads legible without
    // requesting the finer style level across the whole visible globe.
    expect(current.styleZoom).toBeGreaterThan(expected.zoom);
    expect(current.styleZoom).toBeLessThan(initial.styleZoom);
    expect(current.zoom).toBe(Math.floor(expected.zoom));
    expect(current.zoom).not.toBe(initial.zoom);
    const cold = cameraFrame({
      projection: new WebMercatorProjection(),
      longitude: 121.483,
      latitude: 31.226,
      height: 1800,
      heading: Math.PI / 4,
      pitch: 5 * Math.PI / 180,
      width: 1569,
      heightPixels: 906,
      fovY: 36.87511294314776 * Math.PI / 180,
    });
    expect(zoomForFrame(pyramid, cold, new WeakMap())!.styleZoom).toBeCloseTo(current.styleZoom, 10);
    const deep = new OverscaledTileID(25, 0, 25, 13722 * 2 ** 11, 6693 * 2 ** 11, mercatorWorld);
    expect(sky.select(deep)!.canonical.z).toBeGreaterThan(current.zoom);
    const distant = new OverscaledTileID(25, 0, 25, (13722 + 500) * 2 ** 11, 6693 * 2 ** 11, mercatorWorld);
    expect(sky.select(distant)!.canonical.z).toBeLessThan(current.zoom);
    expect(sky.allows(deep)).toBe(false);
    const rays = vi.spyOn(frame.camera, 'getPickRay');
    expect(sourceTileLodForFrame(pyramid, frame, cache, 0)).toBe(sky);
    expect(zoomForFrame(pyramid, frame, cache)).toBe(current);
    expect(rays).not.toHaveBeenCalled();
  });

  it('keeps actual high-altitude horizon range out of the virtual Mercator focus', () => {
    const frame = cameraFrame({
      projection: new WebMercatorProjection(),
      width: 1280,
      heightPixels: 720,
    });
    const position = Cartesian3.fromRadians(-0.5046846638637892, 0.8254161107998728, 1624731.2362690112);
    const direction = new Cartesian3(0.0011260286238370942, 0.961477206042762, -0.27488236451206305);
    const right = Cartesian3.normalize(Cartesian3.cross(direction, Cartesian3.UNIT_Z, new Cartesian3()), new Cartesian3());
    frame.camera.setView({
      destination: position,
      orientation: {
        direction,
        up: Cartesian3.cross(right, direction, new Cartesian3()),
      },
    });
    const pyramid = {
      getSource: () => ({ type: 'vector', maxzoom: 18, reparseOverscaled: true }),
      world: mercatorWorld,
    };
    const cache = new WeakMap();
    const zoom = zoomForFrame(pyramid, frame, cache)!;
    const camera = sourceLodCamera(frame, frame.mapProjection, 1280, 720)!;
    const focus = globeCameraFocus(frame.camera, frame.mapProjection, 1280, 720)!;
    expect(focus.center.elevation).toBe(0);
    expect(focus.cameraToCenterDistance).toBeGreaterThan(1624731);
    expect(zoom.styleZoom).toBeLessThan(5);
    expect(camera.centerDistance).toBeGreaterThanOrEqual(camera.height);
    const lod = sourceTileLodForFrame(pyramid, frame, cache, 0)!;
    const world = new OverscaledTileID(0, 0, 0, 0, 0, mercatorWorld);
    const far = new OverscaledTileID(5, 0, 5, 31, 10, mercatorWorld);
    expect(lod.desiredZoom(world)).toBeLessThan(5);
    expect(lod.desiredZoom(far)).toBeLessThan(5);
    // Even a full-world ground authorization has a bounded mathematical
    // covering at the actual scale; no ad hoc tile-count cap participates.
    const ids = globeVisibleTileIDs({
      _surface: {
        _tilesToRender: [
          {
            level: 0,
            x: 0,
            y: 0,
            rectangle: {
              west: -Math.PI,
              south: -1.4,
              east: Math.PI,
              north: 1.4,
            },
          },
        ],
      },
    }, mercatorWorld, 0, 18, lod);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.length).toBeLessThanOrEqual(4 ** 4);
  });

  it('restores foreground coverage when an existing terrain tile rises into the frustum', () => {
    const view = cameraFrame({
      projection: new WebMercatorProjection(),
      longitude: 6.92011,
      latitude: 45.98098,
      height: 2136,
      heading: 200.1 * Math.PI / 180,
      pitch: -9.2 * Math.PI / 180,
      width: 1099,
      heightPixels: 778,
    });
    const { camera } = view;
    const frame = {
      ...view,
      cullingVolume: camera.frustum.computeCullingVolume(camera.positionWC, camera.directionWC, camera.upWC),
    };
    const postRender = new Event();
    const tileBoundingRegion = { minimumHeight: 0, maximumHeight: 0 };
    const tile = {
      level: 14,
      x: 8506,
      y: 5830,
      rectangle: new WebMercatorTilingScheme().tileXYToRectangle(8506, 5830, 14),
      data: { tileBoundingRegion },
    };
    const source = {
      type: 'vector',
      minzoom: 0,
      maxzoom: 14,
      tileSize: 512,
    };
    // The neighbour's sphere reaches the view, but its ground footprint
    // is below the frustum until the terrain height is known.
    const neighbour = new OverscaledTileID(14, 0, 14, 8505, 5830, mercatorWorld);
    const pyramid = {
      getSource: () => source,
      world: mercatorWorld,
      getLoadedTileIDs: () => [neighbour],
    };
    const covering = new SceneTileCovering(vi.fn());
    covering.observe({
      mode: SceneMode.SCENE3D,
      globe: {
        _surface: {
          _tilesToRender: [tile],
        },
      },
      _frameState: frame,
      postRender,
    });
    postRender.raiseEvent();
    expect(covering.covering(pyramid, frame, 4)!.idealTileIDs).toHaveLength(0);
    camera.lookRight(0.0001);
    frame.cullingVolume = camera.frustum.computeCullingVolume(camera.positionWC, camera.directionWC, camera.upWC);
    expect(covering.covering(pyramid, frame, 4)!.idealTileIDs).toHaveLength(0);
    tileBoundingRegion.minimumHeight = 1100;
    tileBoundingRegion.maximumHeight = 1700;
    postRender.raiseEvent();
    const ids = covering.covering(pyramid, frame, 4)!.idealTileIDs;
    expect(ids.map(id => id.canonical.toString())).toEqual(['14/8506/5830']);
    camera.lookLeft(0.0001);
    frame.cullingVolume = camera.frustum.computeCullingVolume(camera.positionWC, camera.directionWC, camera.upWC);
    expect(covering.covering(pyramid, frame, 4)!.idealTileIDs).toContain(neighbour);
    covering.destroy();
  });

  it('rechecks source limits without a pose or center zoom change', () => {
    const frame = cameraFrame({
      projection: new WebMercatorProjection(),
      longitude: 121.483,
      latitude: 31.226,
      height: 1800,
      heading: Math.PI / 4,
      pitch: -15 * Math.PI / 180,
      width: 1569,
      heightPixels: 906,
      fovY: 36.87511294314776 * Math.PI / 180,
    });
    const source = {
      type: 'vector',
      minzoom: 0,
      maxzoom: 14,
      tileSize: 512,
    };
    const pyramid = {
      getSource: () => source,
      world: mercatorWorld,
    };
    const cache = new WeakMap();
    const initialZoom = zoomForFrame(pyramid, frame, cache)!;
    const initial = sourceTileLodForFrame(pyramid, frame, cache, 0)!;
    const far = new OverscaledTileID(14, 0, 14, 13760, 6720, mercatorWorld);
    expect(initial.select(far)!.canonical.z).toBeLessThan(12);
    const rays = vi.spyOn(frame.camera, 'getPickRay');
    source.minzoom = 12;
    expect(zoomForFrame(pyramid, frame, cache)).toBe(initialZoom);
    expect(sourceTileLodForFrame(pyramid, frame, cache, 0)!.select(far)).toBeUndefined();
    source.maxzoom = 16;
    expect(sourceTileLodForFrame(pyramid, frame, cache, 0)!.maxZoom).toBe(16);
    expect(sourceTileLodForFrame(pyramid, frame, cache, 2)!.maxZoom).toBe(18);
    expect(rays).not.toHaveBeenCalled();
  });

  it.each(poses)('agrees with actual MapLibre coveringTiles at pitch $pitch and zoom $zoom', ({ pitch, zoom, center, roll }) => {
    const oracle = maplibreCamera({
      width: 1569,
      height: 906,
      zoom,
      center,
      bearing: 45,
      pitch,
      roll,
      fov: 36.87511294314776,
    });
    const lod = new SourceTileLod(maplibreLodCamera(oracle), oracle.camera.zoom, 0, 14, false, mercatorWorld);
    const selected = coveringTiles(oracle.camera, oracle.context.worldCoordinateHelper, { minzoom: 0, maxzoom: 14, tileSize: 512 });
    expect(selected.length).toBeGreaterThan(0);
    for (const { canonical } of selected) {
      const span = 2 ** (14 - canonical.z);
      // Every chosen footprint must stop at the oracle's ancestor, including
      // all four corners of its finest source cells and the far z10–13 tiles.
      for (const dx of [0, span - 1]) {
        for (const dy of [0, span - 1]) {
          const probe = new OverscaledTileID(14, 0, 14, canonical.x * span + dx, canonical.y * span + dy, mercatorWorld);
          expect(lod.select(probe)?.canonical.toString()).toBe(canonical.toString());
        }
      }
    }
  });

  it.each([
    {
      zoom: 14.7,
      minzoom: 12,
      maxzoom: 14,
      roundZoom: true,
      reparseOverscaled: false,
    },
    {
      zoom: 16.7,
      minzoom: 0,
      maxzoom: 13,
      roundZoom: false,
      reparseOverscaled: true,
    },
    {
      zoom: 25,
      minzoom: 0,
      maxzoom: 25,
      roundZoom: false,
      reparseOverscaled: false,
    },
  ])('preserves wrapped MapLibre selections at source limits $minzoom–$maxzoom with zoom $zoom', ({ zoom, minzoom, maxzoom, roundZoom, reparseOverscaled }) => {
    const map = maplibreCamera({
      width: 1569,
      height: 906,
      zoom,
      center: [179.999999, 31.268917513243924],
      bearing: 45,
      pitch: 75,
      fov: 36.87511294314776,
    });
    const lod = new SourceTileLod(maplibreLodCamera(map), map.camera.zoom, minzoom, maxzoom, roundZoom, mercatorWorld, reparseOverscaled);
    const oracle = coveringTiles(map.camera, map.context.worldCoordinateHelper, {
      minzoom,
      maxzoom,
      tileSize: 512,
      roundZoom,
      reparseOverscaled,
    });
    expect(oracle.length).toBeGreaterThan(0);
    expect(oracle.some(id => id.wrap !== 0)).toBe(true);
    for (const id of oracle) {
      const span = 2 ** (maxzoom - id.canonical.z);
      for (const dx of [0, span - 1]) {
        for (const dy of [0, span - 1]) {
          const probe = new OverscaledTileID(Math.max(maxzoom, id.overscaledZ), id.wrap, maxzoom, id.canonical.x * span + dx, id.canonical.y * span + dy, mercatorWorld);
          const selected = lod.select(probe)!;
          expect(selected.wrap).toBe(id.wrap);
          expect(selected.canonical.toString()).toBe(id.canonical.toString());
          expect(selected.overscaledZ).toBe(id.overscaledZ);
        }
      }
    }
  });
});
