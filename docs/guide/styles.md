# Styles and sources

[Home](../../README.md) · [简体中文](styles.zh-CN.md)

Use the quick start’s `viewer` and replace Liberty with this style. This inline GeoJSON point has a stable ID for the highlighting example.

```ts
import { CesiumVectorTileset } from 'cesium-vector-tileset';

const map = new CesiumVectorTileset({
  allowPicking: { circle: true },
  style: {
    version: 8,
    sources: {
      places: {
        type: 'geojson',
        data: {
          type: 'Feature',
          id: 1,
          properties: { name: 'Barcelona' },
          geometry: { type: 'Point', coordinates: [2.17, 41.39] },
        },
      },
    },
    layers: [{
      id: 'cities',
      type: 'circle',
      source: 'places',
      paint: {
        'circle-radius': 12,
        'circle-color': ['case', ['boolean', ['feature-state', 'selected'], false], '#ff7834', '#00756c'],
      },
    }],
  },
});
await map.whenReady();
viewer.scene.primitives.add(map);
```

Set `source` to the source ID in the style. For vector tiles, set `source-layer` to the layer name inside each tile. Omit it for GeoJSON. See the [example styles](https://github.com/vesiumjs/cesium-vector-tileset/tree/main/src/styles).

## Switch styles

Use `setStyle()` to remove the cities layer. Unchanged sources can reuse their loaded tiles.

```ts
map.errorEvent.addEventListener(error => console.error(error));
const nextStyle = {
  ...map.styleSpec,
  layers: map.styleSpec.layers.filter(layer => layer.id !== 'cities'),
};
map.setStyle(nextStyle);
```

If initialization fails, `fromUrl()` and `whenReady()` reject. Listen to `errorEvent` for subsequent style and resource errors. An invalid style leaves the current style in place. Switching tile grids with `setStyle()` throws an exception. Create a new map for a different grid.

## Authenticated requests

Replace the example host with your trusted tile server. Keep access tokens out of shared demo URLs.

Use `transformRequest` to add headers for a specific host. Return `undefined` to leave a request unchanged. This applies to styles, sources, tiles, sprites, fonts and images.

```ts
function loadPrivateMap(styleUrl: string, token: string) {
  return CesiumVectorTileset.fromUrl(styleUrl, {
    transformRequest: url => url.startsWith('https://tiles.example.com/')
      ? {
          url,
          headers: { Authorization: `Bearer ${token}` }
        }
      : undefined,
  });
}
```

## Icons and patterns

Register each image under the name used by the style. Supply unpremultiplied RGBA pixels, such as canvas `ImageData`.

```ts
const canvas = document.createElement('canvas');
canvas.width = canvas.height = 64;
const context = canvas.getContext('2d')!;
function marker(color: string) {
  context.fillStyle = color;
  context.fillRect(0, 0, 64, 64);
  return context.getImageData(0, 0, 64, 64);
}
map.addImage('marker', marker('#00756c'), { pixelRatio: 2 });
map.updateImage('marker', marker('#ff7834'));
map.removeImage('marker');
```

After registration, a symbol layer can set `icon-image` to `marker`. The last line shows how to release the image when no layer uses it.

## Attribution

Follow each provider’s attribution requirements. By default, Cesium displays the `attribution` from the style or TileJSON for sources drawn in view. Set `showCreditsOnScreen: false` to move credits into Cesium’s attribution popup. Add missing credits yourself.

[Picking and highlighting](../guide/interaction.md) · [API reference](../reference/api.md) · [Style compatibility](../reference/compatibility.md)
