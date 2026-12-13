# CesiumVectorTileset API

[Home](../../README.md) · [简体中文](api.zh-CN.md)

Upgrading from 1.x? The fields returned by picking have changed in 2.0.0. See the [changelog](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/CHANGELOG.md) for migration instructions.

`CesiumVectorTileset` extends Cesium’s `PrimitiveCollection`. Add it to `viewer.scene.primitives` and let Cesium run the frame hooks.

## Creation and options

Use `await CesiumVectorTileset.fromUrl(url, options)` for a style URL. For a style object, use `new CesiumVectorTileset({ style, ...options })` and await `map.whenReady()`.

| Option | Default | Purpose |
| --- | --- | --- |
| `style` | Required by constructor | A `TilesetStyleSpecification` object |
| `signal` | None | Only for `fromUrl`. Cancel initialization with an `AbortController` |
| `show` | `true` | Initial visibility |
| `allowPicking` | `false` | Boolean or switches by layer type. Omitted types stay disabled |
| `heightReference` | `HeightReference.NONE` | Ground placement in 3D. Symbols sample terrain independently |
| `gpuMemoryBudgetBytes` | 268435456 | Tile GPU memory budget. Active tiles may exceed it |
| `zoomLevelsToOverscale` | 4 | Levels above a vector source’s maximum zoom that reparse its deepest available tiles |
| `localIdeographFontFamily` | `'sans-serif'` | Font for local CJK ideographs. Set to `false` to request them from the glyph server |
| `transformRequest` | None | Rewrite resource URLs or headers. Return request parameters, a promise of parameters or `undefined` |
| `showCreditsOnScreen` | `true` | Show credits on screen. Set to `false` for Cesium’s credit popup |

## Readiness and errors

`ready` and `whenReady()` track initial style setup. `tilesLoaded` also checks sources, uploads, paint updates and pending symbol work for the current view. It can become `false` again after camera movement.

Initialization failures reject the promise. After creation, `errorEvent` reports validation, resource and Worker failures. Changing grids with `setStyle`, changing image dimensions with `updateImage` or using feature state before readiness throws synchronously.

```ts
const unsubscribe = map.errorEvent.addEventListener(error => console.error(error));
// Call when done listening
unsubscribe();
```

## Members

- Read and write `show` and `showCreditsOnScreen`. Read the current `styleSpec` and apply changes with `setStyle(style)`.
- Manage named images with `addImage(id, image, options?)`, `updateImage(id, image, options?)` and `removeImage(id)`. Updates must preserve dimensions.
- Merge state with `setFeatureState(target, state)`, read it with `getFeatureState(target)` and clear one key or all state with `removeFeatureState(target, key?)`. Omitting the ID broadens the removal scope.
- Set the tile cache budget with `setGpuMemoryBudgetBytes(bytes)`. Read the current counters with `stats()`.
- Register and remove custom grids with the static methods `addProjection(crs)` and `removeProjection(name)`.

## Reading statistics

`renderableTiles` includes fallback parents and children. `pendingPublishes` counts tiles awaiting publication. `gpuMemory` covers the tile budget. `renderPassGpuBytes` separately tracks terrain textures and offscreen targets for translucent extrusions. `submittedCommands` counts commands before Cesium culling. It cannot predict feature counts or frame rate.

[Setup and deployment](../guide/setup.md) · [Styles and sources](../guide/styles.md) · [Picking and highlighting](../guide/interaction.md) · [Terrain and occlusion](../guide/terrain.md) · [Tile grids and projections](../guide/projections.md)
