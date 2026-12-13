# Style compatibility

[Home](../../README.md) · [简体中文](compatibility.zh-CN.md)

Upgrading from 1.x? The fields returned by picking have changed in 2.0.0. See the [changelog](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/CHANGELOG.md) for migration instructions.

The library implements a subset of the MapLibre version 8 style specification.

## Sources

| Source type                | Support         | Notes                                                                                  |
| -------------------------- | --------------- | -------------------------------------------------------------------------------------- |
| `vector`                   | Supported       | MVT and MLT vector tiles.                                                              |
| `geojson`                  | Supported       | Inline GeoJSON or a GeoJSON URL.                                                       |
| `raster`                   | Supported       | Raster image tiles.                                                                    |
| `image`, `video`, `canvas` | Supported       | Georeferenced images, video and canvas content.                                        |
| `raster-dem`               | **Unsupported** | The style fails to load. Load elevation through Cesium. See the [terrain guide](../guide/terrain.md). |

## Layers and rendering

| Feature                                | Support         | Notes                                                                                           |
| -------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------- |
| Scene modes                            | Supported       | 3D globe, 2D and Columbus View.                                                                 |
| Layer types                            | Supported       | `background`, `fill`, `line`, `circle`, `symbol`, `fill-extrusion` and `raster`.                |
| Expressions and filters                | Supported       | Data-driven styling, icons and image patterns.                                                  |
| Text                                   | Supported       | Includes bidirectional text. Fonts must cover the glyphs you display.                           |
| Draping                                | Partial         | Terrain in 3D. Only plain fills follow 3D Tiles. [Terrain guide](../guide/terrain.md). |
| Feature picking                        | Supported       | Through Cesium's `scene.pick` and `scene.drillPick`, including labels and icons.                |
| `heatmap`, `hillshade`, `color-relief` | **Unsupported** | A style with these layer types fails to load.                                                   |
| `line-gradient`                        | **Unsupported** | A style that uses it fails to load.                                                             |
| `*-layer-blend`                        | Ignored         | Values other than `"normal"` draw as `"normal"`, with a console warning.                        |

## Migrating an existing style

Check source and layer types first, then paint properties. When removing an unsupported source, remove all layers that depend on it. Configure elevation in Cesium.

If initialization fails, inspect the rejection from `fromUrl()` or `whenReady()`. After initialization, listen to `errorEvent` for tile, font and style errors.

[Styles and sources](../guide/styles.md) · [Terrain and occlusion](../guide/terrain.md) · [Tile grids and projections](../guide/projections.md)
