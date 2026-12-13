# Tile grids and projections

[Home](../../README.md) · [简体中文](projections.zh-CN.md)

Upgrading from 1.x? The fields returned by picking have changed in 2.0.0. See the [changelog](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/CHANGELOG.md) for migration instructions.

All sources in a map share one tile grid. The grid determines which tiles to load and where to place them. Style zoom and pixel sizes always use Web Mercator semantics.

The default grid is Web Mercator (EPSG:3857). The `mercator`, `globe` and `vertical-perspective` projections all use it. To select another grid, set `projection.type` to a string. A projection expression triggers a warning and falls back to the default grid.

## EPSG:4326

Use the built-in `EPSG:4326` grid for longitude/latitude tiles. The example style sets `projection: { type: 'EPSG:4326' }`.

```ts
const map = await CesiumVectorTileset.fromUrl(
  'https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/src/styles/esri-wgs84.json',
);
viewer.scene.primitives.add(map);
```

Zoom 0 of this grid is a single 360° square whose top edge is at 90°N, so only its upper half holds data. This matches MapLibre's tile matrix set `{ origin: [-180, 90], extentAtZoom0: 360 }`. The common 2×1 level 0 of plate carrée services is therefore zoom 1 here. Set `minzoom: 1`. If the service numbers that level 0, rewrite `z` to `z - 1` in `transformRequest`.

## Other projections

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
    version: 8,
    sources: {
      center: {
        type: 'geojson',
        data: { type: 'Point', coordinates: [114, 30] },
      },
    },
    layers: [{ id: 'point', type: 'circle', source: 'center' }],
    projection: { type: 'EPSG:4547' }
  },
});
await map.whenReady();
viewer.scene.primitives.add(map);
```

Grid names need a colon, like `EPSG:4547`. `CesiumVectorTileset.removeProjection(name)` unregisters a grid. Maps that already use it keep working. Built-in grids cannot be added or removed. A style that names an unregistered grid fails to load.

A map keeps its grid for life. `setStyle()` throws if the new style selects another grid, so create a new map instead. To show Web Mercator and another grid together, use two maps.

## Limitations

- Tile URLs may use `{bbox}`, which expands to the tile bounds in grid units as `minX,minY,maxX,maxY`. In EPSG:4326 that is longitude before latitude. WMS 1.3.0 puts latitude first for EPSG:4326, so request `CRS:84` instead. `{bbox-epsg-3857}` works only in Web Mercator.
- GeoJSON sources are projected into the grid. Segments are straight in the grid plane, as in MapLibre.
- Custom grids do not wrap across the antimeridian, and data outside the projection's valid area cannot be placed correctly.
- In 2D and Columbus View, lines and outlines on very large custom-grid tiles are clipped only approximately at curved tile edges.

[Setup and deployment](../guide/setup.md) · [Styles and sources](../guide/styles.md)
