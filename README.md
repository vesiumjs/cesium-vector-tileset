# cesium-vector-tileset [![npm version](https://img.shields.io/npm/v/cesium-vector-tileset.svg)](https://www.npmjs.com/package/cesium-vector-tileset)

English | [简体中文](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/README.zh-CN.md)

Render vector maps in Cesium with MapLibre styles. Add a single primitive to your scene to explore streets, buildings and labels, and pick features as you navigate.

[Live demo](https://vesiumjs.github.io/cesium-vector-tileset/?preset=barcelona&source=liberty&mode=3d&lang=en) · [API reference](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/reference/api.md) · [Style compatibility](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/reference/compatibility.md) · [Changelog](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/CHANGELOG.md)

Select a screenshot to open the scene in the live demo.

|                                                                                                            Barcelona · Coastline                                                                                                             |                                                                                                               Manhattan · 3D buildings                                                                                                               |                                                                                                              Mont Blanc · Terrain                                                                                                              |
| :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: |
| [![Barcelona · Coastline](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-barcelona-overview.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=barcelona&source=liberty&mode=3d&lang=en) |  [![Manhattan · 3D buildings](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-manhattan-buildings.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=manhattan&source=buildings&mode=3d&lang=en)  | [![Mont Blanc · Terrain](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-mont-blanc.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=mont-blanc&source=liberty&mode=3d&terrain=1&lang=en) |
|                                                                                                           Shanghai · Huangpu River                                                                                                           |                                                                                                              Amsterdam · Canal district                                                                                                              |                                                                                                              London · The Thames                                                                                                               |
|  [![Shanghai · Huangpu River](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-shanghai-river.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=shanghai&source=liberty&mode=3d&lang=en)  | [![Amsterdam · Canal district](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-amsterdam-buildings.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=amsterdam&source=buildings&mode=3d&lang=en) |       [![London · The Thames](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-london-bridge.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=london&source=liberty&mode=3d&lang=en)       |
|                                                                                                               Paris · Streets                                                                                                                |                                                                                                                   London · 2D map                                                                                                                    |                                                                                                                World · 3D globe                                                                                                                |
|         [![Paris · Streets](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-paris-streets.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=paris&source=bright&mode=3d&lang=en)         |             [![London · 2D map](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-london-2d.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=london&source=positron&mode=2d&lang=en)              |         [![World · 3D globe](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-world-overview.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=world&source=world&mode=3d&lang=en)          |

Use **Copy preset link** to share the selected scene, style and view. The link opens at the preset camera position.

- Switch between the 3D globe, 2D maps and Columbus View.
- Combine vector tiles, GeoJSON and raster imagery with data-driven styles.
- Place text and icons with collision detection and inspect features with Cesium picking.
- Display terrain and buildings in 3D. See [Terrain and occlusion](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/guide/terrain.md) for layer-specific behavior.

Upgrading from 1.x? The fields returned by picking have changed in 2.0.0. See the [changelog](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/CHANGELOG.md) for migration instructions.

## Install

```bash
pnpm add cesium@^1.146.0 cesium-vector-tileset
```

Use Cesium 1.146 or later in the 1.x series. Share one copy of Cesium between the viewer and the library. Configure Cesium’s static assets as described in [Setup and deployment](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/guide/setup.md).

## Quick start

This example opens central Barcelona with OpenFreeMap’s Liberty style. If you already have a viewer, use the last three lines to load the map.

```html
<div id="map" style="position: fixed; inset: 0"></div>
```

```ts
import { Cartesian3, Viewer } from 'cesium';
import { CesiumVectorTileset } from 'cesium-vector-tileset';
import 'cesium/Build/Cesium/Widgets/widgets.css';

const viewer = new Viewer('map', {
  baseLayer: false,
  baseLayerPicker: false,
  geocoder: false,
  timeline: false,
  animation: false,
  navigationInstructionsInitiallyVisible: false,
});
viewer.camera.setView({
  destination: Cartesian3.fromDegrees(2.17, 41.39, 12000),
});

const styleUrl = 'https://tiles.openfreemap.org/styles/liberty';
const map = await CesiumVectorTileset.fromUrl(styleUrl, { allowPicking: true });
viewer.scene.primitives.add(map);
```

`fromUrl()` resolves when the style is ready. Tiles load on demand after the map joins the scene. This example enables picking, which is off by default.

## Common tasks

Pass a new style object to change the map. This example hides text and icons while keeping other layers.

```ts
const style = map.styleSpec;
map.setStyle({
  ...style,
  layers: style.layers.filter(layer => layer.type !== 'symbol'),
});
```

In a Cesium click handler, read the feature from `viewer.scene.pick(position)?.id`. To highlight a selection, add a `feature-state` expression to your style. See [Picking and highlighting](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/guide/interaction.md).

Set `map.show = false` to hide the map temporarily. With the default primitive collection, `viewer.scene.primitives.remove(map)` removes and destroys it.

To drape geometry in 3D, configure terrain in Cesium and pass `heightReference: HeightReference.CLAMP_TO_GROUND` when creating the map.

## What works

| Area         | Support                                                                      |
| ------------ | ---------------------------------------------------------------------------- |
| Sources      | MVT, MLT, GeoJSON, raster tiles, images, video and canvas                    |
| Style layers | `background`, `fill`, `line`, `circle`, `symbol`, `fill-extrusion`, `raster` |
| Terrain      | Cesium supplies elevation. Only plain fills drape over 3D Tiles              |
| Unsupported  | `raster-dem`, `heatmap`, `hillshade`, `color-relief`, `line-gradient`        |

## Documentation

[Setup and deployment](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/guide/setup.md) · [Styles and sources](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/guide/styles.md) · [Picking and highlighting](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/guide/interaction.md)

[Terrain and occlusion](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/guide/terrain.md) · [Tile grids and projections](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/guide/projections.md) · [API reference](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/reference/api.md) · [Style compatibility](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/reference/compatibility.md)

[Example styles](https://github.com/vesiumjs/cesium-vector-tileset/tree/main/src/styles) · [Contributing](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/AGENTS.md) · [Development notes (Chinese)](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/development/README.md) · [GitHub Issues](https://github.com/vesiumjs/cesium-vector-tileset/issues)

## License and data

The project uses the [MIT license](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/LICENSE). It renders with Cesium and adapts code from MapLibre GL JS. The package includes third-party notices.

Follow your data providers’ attribution requirements. The demo and screenshots use data from [OpenFreeMap](https://openfreemap.org/), [OpenMapTiles](https://openmaptiles.org/), © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors and the [MapLibre demo tiles](https://demotiles.maplibre.org/). The terrain example uses ArcGIS World Elevation.
