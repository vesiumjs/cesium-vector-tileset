# Setup and deployment

[Home](../../README.md) · [简体中文](setup.zh-CN.md)

Start with the installation and viewer example on the home page. For Vite, use the [demo configuration](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/vite.config.ts) as a reference for serving static assets. The package declares Node.js 22.13.0 or later.

For Vite with TypeScript, include `vite/client` in your project types for CSS imports.

## Asset checklist

1. Resolve Cesium to the same installation in the app and library. The project develops against 1.148.1 and declares `^1.146.0` as its peer range.
2. Serve the Cesium `Workers`, `Assets`, `Widgets` and `ThirdParty` directories. When hosting them manually, set `CESIUM_BASE_URL` to their parent URL before importing Cesium.
3. Inspect style, TileJSON, tile, sprite and glyph requests in the browser. Cross-origin servers must allow requests from your app’s origin.

Import `cesium-vector-tileset/min` for the minified build. The library loads its Worker files relative to its main module, so keep them together if you copy the distributed files.

## Loading and cancellation

Use this with an existing viewer. Call the returned cleanup function when the page unmounts. Aborting releases a pending map. After initialization, remove the map from its primitive collection.

```ts
import type { Viewer } from 'cesium';
import { CesiumVectorTileset } from 'cesium-vector-tileset';

function attachMap(viewer: Viewer, styleUrl: string) {
  const controller = new AbortController();
  let map: CesiumVectorTileset | undefined;
  CesiumVectorTileset.fromUrl(styleUrl, { signal: controller.signal })
    .then((loaded) => {
      if (controller.signal.aborted) {
        loaded.destroy();
        return;
      }
      map = loaded;
      map.errorEvent.addEventListener(error => console.error(error));
      viewer.scene.primitives.add(map);
    })
    .catch((error) => {
      if (!controller.signal.aborted)
        console.error(error);
    });
  return () => {
    controller.abort();
    if (map)
      viewer.scene.primitives.remove(map);
  };
}
```

Remove the map with `viewer.scene.primitives.remove(map)`. The collection destroys it by default. If the collection uses `destroyPrimitives: false`, call `map.destroy()` yourself.

## 2D maps

The demo uses `new WebMercatorProjection()` as the viewer’s `mapProjection`. Use `viewer.scene.morphTo2D(0)` for 2D or `viewer.scene.morphToColumbusView(0)` for Columbus View. Scene modes leave the style’s tile grid unchanged.

[![London in 2D](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-london-2d.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=london&source=positron&mode=2d&lang=en)

[Styles and sources](../guide/styles.md) · [Tile grids and projections](../guide/projections.md) · [API reference](../reference/api.md)
