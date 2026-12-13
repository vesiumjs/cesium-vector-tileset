# Terrain and occlusion

[Home](../../README.md) · [简体中文](terrain.zh-CN.md)

Upgrading from 1.x? The fields returned by picking have changed in 2.0.0. See the [changelog](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/CHANGELOG.md) for migration instructions.

Start with `viewer` and `styleUrl` from the quick start. Replace the map loading step with the following code. The demo uses the same ArcGIS terrain service.

```ts
import { ArcGISTiledElevationTerrainProvider, HeightReference } from 'cesium';

const terrainUrl = 'https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer';
viewer.scene.terrainProvider = await ArcGISTiledElevationTerrainProvider.fromUrl(terrainUrl);
viewer.scene.globe.depthTestAgainstTerrain = true;

const map = await CesiumVectorTileset.fromUrl(styleUrl, {
  heightReference: HeightReference.CLAMP_TO_GROUND,
});
viewer.scene.primitives.add(map);
```

## Choose a height reference

`heightReference` applies in 3D. The default, `NONE`, keeps geometry at ellipsoid height.

| `HeightReference`  | Plain fills          | Lines, outlines, circles, patterns, rasters and extrusions |
| ------------------ | -------------------- | ---------------------------------------------------------- |
| `CLAMP_TO_TERRAIN` | Terrain              | Sample terrain at each vertex                              |
| `CLAMP_TO_GROUND`  | Terrain and 3D Tiles | Sample terrain at each vertex                              |
| `CLAMP_TO_3D_TILE` | 3D Tiles only        | Keep original heights                                      |

Long edges between sampled vertices can cut through or float above steep slopes. To let terrain obscure buildings and other geometry behind it, set `viewer.scene.globe.depthTestAgainstTerrain = true`. This setting affects the entire scene, so the application controls it.

## Text and icons

Text and icons use the terrain height at their anchor plus `symbol-height-offset`, independently of `heightReference`. Set `symbol-height-anchor: "absolute"` to measure the offset from the ellipsoid. Symbols fade when obscured by terrain or models and do not attach to 3D Tiles.

Map-aligned line labels sample terrain at glyph positions. Viewport-aligned labels follow the projected terrain path. Heights may adjust as terrain refines. Perspective and style zoom both affect symbol size at shallow camera angles.

## Using existing elevation data

Remove `raster-dem` sources, the layers that use them and the `terrain` property from a MapLibre style before passing it in, then set up terrain on the Cesium viewer.

Cesium loads terrain that is already in a Cesium format through `CesiumTerrainProvider`. For raw DEM tiles such as Terrain-RGB or Terrarium, decode the heights in your application and provide them through `CustomHeightmapTerrainProvider` or your own `TerrainProvider`, assigned to `viewer.terrainProvider`.

[Tile grids and projections](../guide/projections.md) · [Style compatibility](../reference/compatibility.md)
