import type { StyleSpecification } from '@maplibre/maplibre-gl-style-spec';
import type { FeatureCollection, Point } from 'geojson';
import type { TestTileset, TestViewer } from './browser-types';
import { Cartesian3, Cartographic, Math as CesiumMath, Color, CustomHeightmapTerrainProvider, GeographicTilingScheme, HeightReference, SceneTransforms, Viewer, WebMercatorTilingScheme } from 'cesium';
import { CesiumVectorTileset } from '../../packages/cesium-vector-tileset';
import 'cesium/Build/Cesium/Widgets/widgets.css';

// An analytic Gaussian hill, 2000 m high with a 3 km radius, south of which
// the camera looks north from 800 m: the hilltop rises above the camera's
// eye line, and the ground 8 km beyond the hill lies behind it.
const center = { longitude: 10.0123, latitude: 45.0071 };
const peak = 2000;
const radius = 3000;
const metresPerDegree = Math.PI * 6378137 / 180;
function hillHeight(longitude: number, latitude: number): number {
  const east = (longitude - center.longitude) * metresPerDegree * Math.cos(center.latitude * Math.PI / 180);
  const north = (latitude - center.latitude) * metresPerDegree;
  return peak * Math.exp(-(east * east + north * north) / (radius * radius));
}
const north = (metres: number) => center.latitude + metres / metresPerDegree;
const points = [
  // On the summit: drawn at the rendered terrain height, above the eye line.
  {
    id: 'summit',
    longitude: center.longitude,
    latitude: center.latitude,
    offset: 0,
  },
  // On the ground behind the hill: placed by collision, hidden by terrain depth.
  {
    id: 'behind',
    longitude: center.longitude,
    latitude: north(8000),
    offset: 0,
  },
  // The same ground position raised far above the hill's silhouette.
  {
    id: 'raised',
    longitude: center.longitude + 0.02,
    latitude: north(8000),
    offset: 3000,
  },
];
const data: FeatureCollection<Point> = {
  type: 'FeatureCollection',
  features: points.map((point, index) => ({
    type: 'Feature',
    id: index + 1,
    properties: { name: point.id, offset: point.offset },
    geometry: {
      type: 'Point',
      coordinates: [point.longitude, point.latitude],
    },
  })),
};
const marker = [center.longitude - 0.015, center.latitude];
const road = [center.longitude + 0.015, center.latitude];
const hiddenRoad = [
  center.longitude,
  north(8000),
];
const park = [
  center.longitude + 0.04,
  north(-3000),
];
const style: StyleSpecification = {
  version: 8,
  transition: { duration: 0, delay: 0 },
  sources: {
    park: {
      type: 'geojson',
      data: {
        type: 'Polygon',
        coordinates: [
          [
            [park[0] - 0.004, park[1] - 0.004],
            [park[0] + 0.004, park[1] - 0.004],
            [park[0] + 0.004, park[1] + 0.004],
            [park[0] - 0.004, park[1] + 0.004],
            [park[0] - 0.004, park[1] - 0.004],
          ],
        ],
      },
    },
    points: { type: 'geojson', data },
    marker: {
      type: 'geojson',
      data: { type: 'Point', coordinates: marker },
    },
    road: {
      type: 'geojson',
      data: {
        type: 'MultiLineString',
        // A diagonal keeps the projected width measurable at grazing pitch.
        coordinates: [road, hiddenRoad].map(([lon, lat]) => [
          [lon - 0.006, lat - 0.004],
          [lon + 0.006, lat + 0.004],
        ]),
      },
    },
  },
  layers: [
    {
      id: 'park',
      type: 'fill',
      source: 'park',
      paint: { 'fill-color': '#00ff00', 'fill-opacity': 0.5 },
    },
    {
      id: 'marker',
      type: 'circle',
      source: 'marker',
      paint: { 'circle-color': '#0000ff', 'circle-radius': 8 },
    },
    {
      id: 'road',
      type: 'line',
      source: 'road',
      paint: { 'line-color': '#00ff00', 'line-width': 14 },
    },
    {
      id: 'icons',
      type: 'symbol',
      source: 'points',
      layout: {
        'icon-image': 'square',
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'symbol-height-offset': ['get', 'offset'],
      },
    },
  ],
};

/** Centroid and coverage of the red icon pixels around an expected position. */
function measure(canvas: HTMLCanvasElement, pixels: Uint8Array, expected: { x: number; y: number }, reach = 30) {
  let count = 0;
  let x = 0;
  let y = 0;
  for (let row = Math.floor(expected.y - reach); row <= expected.y + reach; row++) {
    for (let column = Math.floor(expected.x - reach); column <= expected.x + reach; column++) {
      if (column < 0 || row < 0 || column >= canvas.width || row >= canvas.height)
        continue;
      const index = ((canvas.height - 1 - row) * canvas.width + column) * 4;
      if (pixels[index] > 128 && pixels[index + 1] < 64 && pixels[index + 2] < 64) {
        count++;
        x += column + 0.5;
        y += row + 0.5;
      }
    }
  }
  return {
    count,
    center: count
      ? { x: x / count, y: y / count }
      : undefined,
  };
}

async function createSymbolTerrain() {
  const scheme = location.search === '?mercator'
    ? new WebMercatorTilingScheme()
    : new GeographicTilingScheme();
  const viewer = new Viewer('cesium', {
    baseLayer: false,
    animation: false,
    baseLayerPicker: false,
    fullscreenButton: false,
    geocoder: false,
    homeButton: false,
    infoBox: false,
    navigationHelpButton: false,
    sceneModePicker: false,
    selectionIndicator: false,
    timeline: false,
    requestRenderMode: false,
    useBrowserRecommendedResolution: false,
    contextOptions: {
      webgl: { antialias: false },
    },
    msaaSamples: 1,
    terrainProvider: new CustomHeightmapTerrainProvider({
      width: 33,
      height: 33,
      tilingScheme: scheme,
      callback: (x, y, level) => {
        const rectangle = scheme.tileXYToNativeRectangle(x, y, level);
        const heights = new Float32Array(33 * 33);
        for (let row = 0; row < 33; row++) {
          for (let column = 0; column < 33; column++) {
            const location = new Cartesian3(rectangle.west + (rectangle.east - rectangle.west) * column / 32, rectangle.north - (rectangle.north - rectangle.south) * row / 32, 0);
            const projected = scheme instanceof WebMercatorTilingScheme
              ? scheme.projection.unproject(location)
              : undefined;
            const longitude = projected
              ? CesiumMath.toDegrees(projected.longitude)
              : location.x;
            const latitude = projected
              ? CesiumMath.toDegrees(projected.latitude)
              : location.y;
            heights[row * 33 + column] = hillHeight(longitude, latitude);
          }
        }
        return heights;
      },
    }),
  }) as unknown as TestViewer;
  viewer.scene.globe.depthTestAgainstTerrain = scheme instanceof WebMercatorTilingScheme;
  viewer.scene.globe.baseColor = Color.BLACK;
  viewer.scene.globe.showGroundAtmosphere = false;
  viewer.scene.globe.enableLighting = false;
  viewer.scene.skyAtmosphere!.show = false;
  viewer.scene.skyBox!.show = false;
  viewer.scene.fog.enabled = false;
  viewer.scene.backgroundColor = Color.BLACK;
  // Cesium's own screen-space error alone decides terrain detail.
  viewer.scene.globe.maximumScreenSpaceError = 2;
  const errors: string[] = [];
  viewer.scene.renderError.addEventListener((_scene, error: Error) => errors.push(error.stack ?? error.message));
  const tileset = new CesiumVectorTileset({
    style: structuredClone(style),
    heightReference: HeightReference.CLAMP_TO_GROUND,
    allowPicking: true,
  }) as unknown as TestTileset;
  const image = {
    width: 16,
    height: 16,
    data: new Uint8Array(16 * 16 * 4),
  };
  for (let index = 0; index < image.data.length; index += 4)
    image.data.set([255, 0, 0, 255], index);
  tileset.addImage('square', image, { pixelRatio: 1 });
  viewer.scene.primitives.add(tileset);
  viewer.camera.setView({
    destination: Cartesian3.fromDegrees(center.longitude, north(-15000), 800),
    orientation: {
      heading: 0,
      pitch: CesiumMath.toRadians(1),
      roll: 0,
    },
  });
  let pixels: Uint8Array | undefined;
  let frames = 0;
  viewer.scene.postRender.addEventListener(() => {
    pixels = viewer.scene.context.readPixels({ width: viewer.canvas.width, height: viewer.canvas.height });
    frames++;
  });
  return {
    ready: () => tileset.tilesLoaded && viewer.scene.globe.tilesLoaded && frames > 30 && !!pixels,
    capture() {
      const scene = viewer.scene as unknown as Parameters<typeof SceneTransforms.worldToWindowCoordinates>[0];
      const placed = [
        ...tileset._renderer.symbol._tiles.values(),
      ].flatMap(entry => entry.batches.flatMap(batch => batch.icon
        ? batch.icon.instances.map(instance => ({
            longitude: CesiumMath.toDegrees(instance.anchor.longitude),
            latitude: CesiumMath.toDegrees(instance.anchor.latitude),
            opacity: batch.icon!.opacities[instance.vertexStart],
            height: batch.icon!.heights[instance.vertexStart],
          }))
        : []));
      return {
        errors,
        surfaces: [marker, road, hiddenRoad, park].map(([lon, lat], index) => {
          const ground = viewer.scene.globe.getHeight(Cartographic.fromDegrees(lon, lat));
          const p = SceneTransforms.worldToWindowCoordinates(scene, Cartesian3.fromDegrees(lon, lat, ground))!;
          const offset = ((viewer.canvas.height - 1 - Math.floor(p.y)) * viewer.canvas.width + Math.floor(p.x)) * 4;
          return {
            ground,
            x: p.x,
            y: p.y,
            channel: pixels![offset + (index === 0
              ? 2
              : 1)],
            picked: !!viewer.scene.pick(p),
          };
        }),
        points: points.map((point) => {
          // The drawn terrain, not the analytic surface, is the reference.
          const ground = viewer.scene.globe.getHeight(Cartographic.fromDegrees(point.longitude, point.latitude));
          const project = (height: number) => {
            const position = SceneTransforms.worldToWindowCoordinates(scene, Cartesian3.fromDegrees(point.longitude, point.latitude, height));
            return position && { x: position.x, y: position.y };
          };
          const expected = ground === undefined
            ? undefined
            : project(ground + point.offset);
          // Worker anchors are quantized to tile units, a fraction of a metre.
          const symbol = placed.find(row => Math.hypot(row.longitude - point.longitude, row.latitude - point.latitude) < 1e-5);
          return {
            id: point.id,
            ground,
            symbol,
            expected,
            ellipsoid: project(point.offset),
            pixels: expected && measure(viewer.canvas, pixels!, expected),
          };
        }),
      };
    },
  };
}

declare global { interface Window { symbolTerrain: Awaited<ReturnType<typeof createSymbolTerrain>> } }
void createSymbolTerrain().then(value => window.symbolTerrain = value);
