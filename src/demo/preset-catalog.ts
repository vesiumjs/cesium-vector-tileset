export const modeOptions = [
  { id: '3d', name: '三维地球', en: '3D globe' },
  { id: '2d', name: '二维地图', en: '2D map' },
  { id: 'cv', name: '哥伦布视图', en: 'Columbus View' },
] as const;
export type DemoMode = typeof modeOptions[number]['id'];

// Style presets describe map appearance only; the `id` is the `source` URL
// parameter. Hosted styles load as-is; files under ../styles are maintained here.
// The tileset shows each style's source `attribution` as Cesium credits.
export const stylePresets = [
  {
    id: 'liberty',
    name: 'OpenFreeMap · Liberty',
    url: 'https://tiles.openfreemap.org/styles/liberty',
  },
  {
    id: 'bright',
    name: 'OpenFreeMap · Bright',
    url: 'https://tiles.openfreemap.org/styles/bright',
  },
  {
    id: 'positron',
    name: 'OpenFreeMap · Positron',
    url: 'https://tiles.openfreemap.org/styles/positron',
  },
  {
    id: 'versatiles',
    name: 'VersaTiles · Colorful',
    url: 'https://tiles.versatiles.org/assets/styles/colorful/style.json',
  },
  {
    id: 'world',
    name: 'MapLibre · 世界概览',
    en: 'MapLibre · World',
    url: 'https://demotiles.maplibre.org/style.json',
  },
  {
    id: 'osm',
    name: 'OSMF · Shortbread Colorful',
    url: 'https://vector.openstreetmap.org/styles/shortbread/colorful.json',
  },
  {
    id: 'basemap-world',
    name: 'BKG · basemap.world',
    url: 'https://sgx.geodatenzentrum.de/gdz_basemapworld_vektor/styles/bm_web_wld_col.json',
  },
  {
    id: 'waymorphic',
    name: 'Waymorphic · 简洁矢量',
    en: 'Waymorphic · Streets',
    url: new URL('../styles/waymorphic.json', import.meta.url).href,
  },
  {
    id: 'maptoolkit',
    name: 'Maptoolkit · 简洁矢量',
    en: 'Maptoolkit · Streets',
    url: new URL('../styles/maptoolkit.json', import.meta.url).href,
  },
  {
    id: 'osm-us',
    name: 'OSM US · 简洁矢量',
    en: 'OSM US · Streets',
    url: new URL('../styles/osm-us.json', import.meta.url).href,
  },
  {
    id: 'buildings',
    name: 'OpenFreeMap · 建筑白模',
    en: 'OpenFreeMap · Buildings',
    url: new URL('../styles/buildings.json', import.meta.url).href,
  },
  {
    // Selects the built-in EPSG:4326 tile grid through `projection.type`.
    id: 'esri-wgs84',
    name: 'Esri · 经纬度格网',
    en: 'Esri · EPSG:4326',
    url: new URL('../styles/esri-wgs84.json', import.meta.url).href,
  },
] as const;

export type StyleId = typeof stylePresets[number]['id'];

/** Each preset defines one camera pose; height is metres above the ellipsoid. */
interface DemoPreset {
  id: string;
  name: string;
  en: string;
  longitude: number;
  latitude: number;
  height: number;
  heading: number;
  pitch: number;
  roll: number;
}

// Camera presets describe views only; the `id` is the `preset` URL parameter.
// Any style can be used with any preset.
export const demoPresets = [
  {
    id: 'barcelona',
    name: '巴塞罗那 · 城区俯视',
    en: 'Barcelona · City center',
    longitude: 2.17,
    latitude: 41.39,
    height: 12000,
    heading: 0,
    pitch: -90,
    roll: 0,
  },
  {
    id: 'world',
    name: '全球视角',
    en: 'World overview',
    longitude: 110,
    latitude: 25,
    height: 18000000,
    heading: 0,
    pitch: -90,
    roll: 0,
  },
  {
    id: 'manhattan',
    name: '曼哈顿 · 高层建筑',
    en: 'Manhattan · Skyline',
    longitude: -74.018,
    latitude: 40.699,
    height: 1000,
    heading: 32,
    pitch: -30,
    roll: 0,
  },
  {
    id: 'amsterdam',
    name: '阿姆斯特丹 · 运河街区',
    en: 'Amsterdam · Canals',
    longitude: 4.886,
    latitude: 52.368,
    height: 450,
    heading: 60,
    pitch: -40,
    roll: 0,
  },
  {
    id: 'london',
    name: '伦敦 · 泰晤士河',
    en: 'London · Thames',
    longitude: -0.091,
    latitude: 51.498,
    height: 1800,
    heading: 0,
    pitch: -55,
    roll: 0,
  },
  {
    id: 'paris',
    name: '巴黎 · 放射路网',
    en: 'Paris · Étoile',
    longitude: 2.295,
    latitude: 48.874,
    height: 4000,
    heading: 0,
    pitch: -90,
    roll: 0,
  },
  {
    // Peak labels stand on the terrain when the terrain option is on.
    id: 'mont-blanc',
    name: '勃朗峰 · 山谷',
    en: 'Mont Blanc · Valley',
    longitude: 6.875,
    latitude: 45.96,
    height: 3400,
    heading: 190,
    pitch: -8,
    roll: 0,
  },
  {
    id: 'chamonix',
    name: '霞慕尼 · 山麓',
    en: 'Chamonix · Foothills',
    longitude: 6.86193,
    latitude: 45.96004,
    height: 2707,
    heading: 188.6,
    pitch: -5.5,
    roll: 0,
  },
  {
    id: 'midtown',
    name: '纽约 · 中城',
    en: 'New York · Midtown',
    longitude: -73.996,
    latitude: 40.746,
    height: 1150,
    heading: 33,
    pitch: -35,
    roll: 0,
  },
  {
    id: 'shanghai',
    name: '上海 · 滨江高层',
    en: 'Shanghai · Riverfront',
    longitude: 121.478,
    latitude: 31.224,
    height: 1600,
    heading: 55,
    pitch: -35,
    roll: 0,
  },
] as const satisfies readonly DemoPreset[];

export type DemoPresetId = typeof demoPresets[number]['id'];
