# cesium-vector-tileset [![npm version](https://img.shields.io/npm/v/cesium-vector-tileset.svg)](https://www.npmjs.com/package/cesium-vector-tileset)

English | [简体中文](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/README.zh-CN.md)

Vector maps for Cesium. Draw roads, water, labels, icons and buildings from a MapLibre style, right alongside the rest of your scene, in 3D, 2D or Columbus View.

[Live demo](https://vesiumjs.github.io/cesium-vector-tileset/) · [Example styles](https://github.com/vesiumjs/cesium-vector-tileset/tree/main/src/styles) · [GitHub](https://github.com/vesiumjs/cesium-vector-tileset)

## Examples

Each image opens the same scene, style and view in the demo. In the demo you can switch each of them independently.

| Scenes                                                                                                                                                                                                                                       | More scenes                                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [![Barcelona · City overview](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-barcelona-overview.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=barcelona&source=liberty&mode=3d)     | [![Manhattan · Skyline](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-manhattan-buildings.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=manhattan&source=buildings&mode=3d) |
| [![London · River and bridges](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-london-bridge.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=london&source=liberty&mode=3d)            | [![World · Globe](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-world-overview.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=world&source=world&mode=3d)                    |
| [![Amsterdam · Canal district](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-amsterdam-buildings.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=amsterdam&source=buildings&mode=3d) | [![Paris · Street network](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-paris-streets.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=paris&source=bright&mode=3d)           |
| [![Shanghai · Riverside](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-shanghai-river.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=shanghai&source=liberty&mode=3d)               | [![London · 2D map](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-london-2d.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=london&source=positron&mode=2d)                   |

## Install

```bash
pnpm add cesium@^1.146.0 cesium-vector-tileset
```

The library needs Cesium 1.146 or later in the 1.x line and is tested with 1.146.0. Use the same Cesium installation for the library and your viewer. Serve Cesium's static assets as usual; with Vite, `unplugin-cesium` does this, as in the demo's [configuration](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/vite.config.ts).

## Quick start

```html
<div id="map" style="height: 100vh"></div>
```

```ts
import { Viewer } from 'cesium';
import { CesiumVectorTileset } from 'cesium-vector-tileset';
import 'cesium/Build/Cesium/Widgets/widgets.css';

const viewer = new Viewer('map', { baseLayer: false });
const map = await CesiumVectorTileset.fromUrl('https://tiles.openfreemap.org/styles/liberty');
viewer.scene.primitives.add(map);
```

`fromUrl()` loads the style and resolves once the map is ready to add. Tiles then load as the camera moves. The map is an ordinary Cesium primitive: add it to any scene, and the camera stays under your control.

## Styles

Any MapLibre version 8 style works within the [supported features](#supported-features). Load one from a URL with `fromUrl()`, or pass a style object to the constructor and wait for it to load:

```ts
const map = new CesiumVectorTileset({ style });
await map.whenReady();
```

The [example styles](https://github.com/vesiumjs/cesium-vector-tileset/tree/main/src/styles) show complete style definitions. A vector layer's `source-layer` must match a layer name in its tiles. The servers for styles, tiles, sprites and fonts must allow cross-origin requests from your page.

Switch to another style at any time. Sources that did not change keep their loaded tiles:

```ts
map.setStyle(nextStyle);
```

## Handling errors

`fromUrl()` and `whenReady()` reject if the style cannot be loaded or initialized. After that, style, source and tile errors arrive on `errorEvent`:

```ts
map.errorEvent.addEventListener(error => console.error(error));
```

`setStyle()` reports an invalid style on `errorEvent` and keeps the current one.

## Common tasks

```ts
map.show = false; // Hide the map without removing it.
const loading = !map.tilesLoaded; // True while visible tiles are still loading.
const stats = map.stats(); // Tile, draw and GPU memory counters.
map.setGpuMemoryBudgetBytes(512 * 1024 * 1024); // Default: 256 MiB.
```

**Authenticated requests.** `transformRequest` rewrites each style, source, tile, sprite, glyph and image request before it is sent. Return `undefined` to send a request unchanged:

```ts
const map = await CesiumVectorTileset.fromUrl(styleUrl, {
  transformRequest: url => url.startsWith('https://tiles.example.com/')
    ? {
        url,
        headers: { Authorization: `Bearer ${token}` }
      }
    : undefined,
});
```

**Images.** Add icons and patterns that the style refers to by name. Pixels are unpremultiplied RGBA, such as canvas `ImageData`:

```ts
const { width, height, data } = canvas.getContext('2d')!.getImageData(0, 0, 64, 64);
map.addImage('marker', { width, height, data }, { pixelRatio: 2 });
map.updateImage('marker', nextImageData); // Same size as before.
map.removeImage('marker');
```

**Feature state.** Set per-feature values that `["feature-state", ...]` expressions in paint properties read, for example to highlight a picked feature. The map repaints without reloading tiles. Vector sources need `sourceLayer`; GeoJSON sources must not set it. Call these after the style has loaded; invalid targets are reported on `errorEvent`.

```ts
map.setFeatureState({ source: 'buildings', sourceLayer: 'building', id: 42 }, { selected: true });
map.getFeatureState({ source: 'buildings', sourceLayer: 'building', id: 42 }); // { selected: true }
map.removeFeatureState({ source: 'buildings', sourceLayer: 'building', id: 42 }, 'selected');
map.removeFeatureState({ source: 'buildings', sourceLayer: 'building' }); // Every feature in the layer.
```

**Removing the map.** `viewer.scene.primitives.remove(map)` destroys the map as well, unless the collection was created with `destroyPrimitives: false`. In that case, call `map.destroy()` yourself.

The TypeScript declarations document every option and method.

## Picking features

Picking is off by default. Enable it when you create the map, either for all layers or by style layer type; types you leave out stay off.

```ts
import type { TilesetPickObject } from 'cesium-vector-tileset';

const map = await CesiumVectorTileset.fromUrl(styleUrl, {
  allowPicking: { fill: true, line: true, symbol: true },
});
viewer.scene.primitives.add(map);

const feature = viewer.scene.pick(windowPosition)?.id as TilesetPickObject | undefined;
if (feature?.layerId) {
  console.log(feature.layerId, feature.featureId, feature.properties);
}
```

Use Cesium's own `scene.pick` or `scene.drillPick`; labels and icons are pickable too. The picked object's `id` holds `type`, `layerId`, `source` and `properties`, plus `featureId` and `sourceLayer` when the feature has them. Raster layers return empty `properties`. Pickable types are `fill`, `line`, `circle`, `symbol`, `fill-extrusion` and `raster`. Fill outlines and patterns follow the type of their style layer.

## Draping on terrain and 3D Tiles

In 3D, fill layers can follow terrain or 3D Tiles instead of the ellipsoid surface:

```ts
import { HeightReference } from 'cesium';

const map = await CesiumVectorTileset.fromUrl(styleUrl, {
  heightReference: HeightReference.CLAMP_TO_GROUND,
});
```

`CLAMP_TO_TERRAIN` and `CLAMP_TO_3D_TILE` are also accepted. Only plain fills drape. Lines, circles, extrusions and fill patterns stay at ellipsoid height.

Labels and icons stand on terrain without this option. With a terrain provider on the viewer, each symbol is drawn at the terrain height under its anchor plus `symbol-height-offset`, and fades out where terrain or 3D Tiles hide it. `symbol-height-anchor: "absolute"` measures the offset from the ellipsoid instead. A label along a line uses the height at its anchor for its whole length, and symbols are not placed on top of 3D Tiles.

## Tile grids and projections

All sources in one map share one tile grid, which the style's `projection` selects. The default is Web Mercator (EPSG:3857), and MapLibre's `mercator`, `globe` and `vertical-perspective` all select it. Only a plain string `projection.type` selects a grid. A projection expression, such as a zoom-based transition, never selects a registered grid: the map logs a warning and uses Web Mercator.

The grid only decides which tiles load and where they go. Style zoom, pixel sizes and expressions keep their Web Mercator meaning in every grid.

### EPSG:4326

Use the built-in `EPSG:4326` grid for longitude/latitude tiles:

```ts
const map = new CesiumVectorTileset({
  style: {
    version: 8,
    projection: { type: 'EPSG:4326' },
    sources: {
      imagery: {
        type: 'raster',
        tiles: ['https://example.com/4326/{z}/{x}/{y}.png'],
        tileSize: 256,
        minzoom: 1,
      },
    },
    layers: [
      { id: 'imagery', type: 'raster', source: 'imagery' }
    ],
  },
});
await map.whenReady();
```

Zoom 0 of this grid is a single 360° square whose top edge is at 90°N, so only its upper half holds data. This matches MapLibre's tile matrix set `{ origin: [-180, 90], extentAtZoom0: 360 }`. The common 2×1 level 0 of plate carrée services is therefore zoom 1 here: set `minzoom: 1`. If the service numbers that level 0, rewrite `z` to `z - 1` in `transformRequest`.

### Other projections

Register any other grid once, before creating maps that use it. The example builds the converter with [proj4](https://www.npmjs.com/package/proj4), which you install yourself (`pnpm add proj4`). The library bundles its own copy for its Workers, but your code needs proj4 to create `projection` on the main thread.

```ts
import proj4 from 'proj4';

const definition = '+proj=tmerc +lat_0=0 +lon_0=114 +k=1 +x_0=500000 +y_0=0 +ellps=GRS80 +units=m +no_defs';
const converter = proj4('EPSG:4326', definition);

CesiumVectorTileset.addProjection({
  name: 'EPSG:4547',
  definition, // proj4 string or WKT; Workers rebuild the converter from it.
  projection: {
    forward: ([lng, lat]) => converter.forward([lng, lat]),
    inverse: ([x, y]) => converter.inverse([x, y]),
  },
  // Top-left corner and side length of the square zoom 0 tile, in projected units.
  tileMatrixSet: {
    origin: [-3500000, 8000000],
    extentAtZoom0: 8000000
  },
});

const map = new CesiumVectorTileset({
  style: {
    ...style,
    projection: { type: 'EPSG:4547' }
  },
});
await map.whenReady();
```

Grid names need a colon, like `EPSG:4547`. `CesiumVectorTileset.removeProjection(name)` unregisters a grid; maps that already use it keep working. Built-in grids cannot be added or removed. A style that names an unregistered grid fails to load.

A map keeps its grid for life: `setStyle()` throws if the new style selects another grid, so create a new map instead. To show Web Mercator and another grid together, use two maps.

Limits:

- Tile URLs may use `{bbox}`, which expands to the tile bounds in grid units as `minX,minY,maxX,maxY`. In EPSG:4326 that is longitude before latitude. WMS 1.3.0 puts latitude first for EPSG:4326, so request `CRS:84` instead. `{bbox-epsg-3857}` works only in Web Mercator.
- GeoJSON sources are projected into the grid. Segments are straight in the grid plane, as in MapLibre.
- Custom grids do not wrap across the antimeridian, and data outside the projection's valid area cannot be placed correctly.
- In 2D and Columbus View, lines and outlines on very large custom-grid tiles are clipped only approximately at curved tile edges.

## Supported features

The library implements a subset of the MapLibre version 8 style specification.

### Sources

| Source type                | Support         | Notes                                                                                  |
| -------------------------- | --------------- | -------------------------------------------------------------------------------------- |
| `vector`                   | Supported       | MVT and MLT vector tiles.                                                              |
| `geojson`                  | Supported       | Inline GeoJSON or a GeoJSON URL.                                                       |
| `raster`                   | Supported       | Raster image tiles.                                                                    |
| `image`, `video`, `canvas` | Supported       | Georeferenced images, video and canvas content.                                        |
| `raster-dem`               | **Unsupported** | The style fails to load. Load elevation through Cesium; [see below](#terrain-and-dem). |

### Layers and rendering

| Feature                                | Support         | Notes                                                                                       |
| -------------------------------------- | --------------- | ------------------------------------------------------------------------------------------- |
| Scene modes                            | Supported       | 3D globe, 2D and Columbus View.                                                             |
| Layer types                            | Supported       | `background`, `fill`, `line`, `circle`, `symbol`, `fill-extrusion` and `raster`.            |
| Expressions and filters                | Supported       | Data-driven styling, icons and image patterns.                                              |
| Text                                   | Supported       | Includes bidirectional text. Fonts must cover the glyphs you display.                       |
| Draping                                | Partial         | Plain fills in 3D; symbols stand on terrain. [See above](#draping-on-terrain-and-3d-tiles). |
| Feature picking                        | Supported       | Through Cesium's `scene.pick` and `scene.drillPick`, including labels and icons.            |
| `heatmap`, `hillshade`, `color-relief` | **Unsupported** | A style with these layer types fails to load.                                               |
| `line-gradient`                        | **Unsupported** | A style that uses it fails to load.                                                         |
| `*-layer-blend`                        | Ignored         | Values other than `"normal"` draw as `"normal"`, with a console warning.                    |

When a style fails to load, `fromUrl()` and `whenReady()` reject and `errorEvent` reports the reason.

### Terrain and DEM

Remove `raster-dem` sources, the layers that use them and the `terrain` property from a MapLibre style before passing it in, then set up terrain on the Cesium viewer.

Cesium loads terrain that is already in a Cesium format through `CesiumTerrainProvider`. For raw DEM tiles such as Terrain-RGB or Terrarium, decode the heights in your application and provide them through `CustomHeightmapTerrainProvider` or your own `TerrainProvider`, assigned to `viewer.terrainProvider`.

## Bundling

Import `cesium-vector-tileset/min` for the minified build. The library loads its Worker files relative to its main module, so keep them together if you copy the distributed files.

## Development

```bash
pnpm install
pnpm dev
```

[AGENTS.md](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/AGENTS.md) describes the contribution and validation conventions, and [CHANGELOG.md](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/CHANGELOG.md) lists changes between releases. Report reproducible problems through [GitHub issues](https://github.com/vesiumjs/cesium-vector-tileset/issues), with the style, camera view and Cesium version.

## License and data

[MIT](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/LICENSE). The project adapts code from MapLibre GL JS and renders with Cesium; the distributed build includes the third-party notices.

Map data keeps its provider's license. Show the attribution your data provider requires. The map shows the `attribution` of each source that a visible layer draws in view, from the style or its TileJSON, as Cesium credits. Credits are on screen by default; set `showCreditsOnScreen: false` to move them into Cesium's data attribution popup. Add a credit yourself for data whose style carries no attribution. The screenshots and the demo use data from [OpenFreeMap](https://openfreemap.org/), [OpenMapTiles](https://openmaptiles.org/), © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors and the [MapLibre demo tiles](https://demotiles.maplibre.org/).
