# Picking and highlighting

[Home](../../README.md) · [简体中文](interaction.zh-CN.md)

Upgrading from 1.x? The fields returned by picking have changed in 2.0.0. See the [changelog](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/CHANGELOG.md) for migration instructions.

## Inspect a clicked feature

Use the quick start’s `viewer` and `styleUrl` and replace the map loading step. Picking is off by default. Set `allowPicking: true` to enable every supported layer type. This example enables fills, lines and symbols only.

```ts
import type { Cartesian2 } from 'cesium';
import type { TilesetPickObject } from 'cesium-vector-tileset';
import { ScreenSpaceEventType } from 'cesium';

const map = await CesiumVectorTileset.fromUrl(styleUrl, {
  allowPicking: { fill: true, line: true, symbol: true },
});
viewer.scene.primitives.add(map);

viewer.screenSpaceEventHandler.setInputAction(({ position }: { position: Cartesian2 }) => {
  const feature = viewer.scene.pick(position)?.id as TilesetPickObject | undefined;
  if (feature?.layerId) {
    console.log(feature.layerId, feature.featureId, feature.properties);
  }
}, ScreenSpaceEventType.LEFT_CLICK);
```

For each hit from `scene.pick` or `scene.drillPick`, read `type`, `layerId`, `source` and `properties` from its `id`. The hit may also include `featureId` and `sourceLayer`. Raster hits have an empty `properties` object.

Supported types are `fill`, `line`, `circle`, `symbol`, `fill-extrusion` and `raster`. Outlines and patterns follow their parent style layer.

## Drive color with feature state

Use `["feature-state", ...]` in paint expressions to highlight features without reloading tiles. Set state after the style loads. Include `sourceLayer` for vector sources and omit it for GeoJSON. Invalid targets trigger `errorEvent`.

Use the following handler with the [point example](styles.md) in place of the previous click handler. Click the point to highlight it or click empty space to clear it.

```ts
import type { Cartesian2 } from 'cesium';
import type { TilesetPickObject } from 'cesium-vector-tileset';
import { ScreenSpaceEventType } from 'cesium';

viewer.screenSpaceEventHandler.setInputAction(({ position }: { position: Cartesian2 }) => {
  const hit = viewer.scene.pick(position)?.id as TilesetPickObject | undefined;
  const selected = hit?.source === 'places' && hit.layerId === 'cities' && hit.featureId === 1;
  map.setFeatureState({ source: 'places', id: 1 }, { selected });
}, ScreenSpaceEventType.LEFT_CLICK);
```

To restore the viewer’s default click behavior, save its handler with `getInputAction` before replacing it and restore it with `setInputAction`. Other primitives can also return an `id`, so check the source and layer first.

## Read and clear state

This example assumes a vector source named `buildings` with a `building` layer and feature ID `42`. The last call clears state for the entire layer.

```ts
map.setFeatureState({ source: 'buildings', sourceLayer: 'building', id: 42 }, { selected: true });
map.getFeatureState({ source: 'buildings', sourceLayer: 'building', id: 42 }); // { selected: true }
map.removeFeatureState({ source: 'buildings', sourceLayer: 'building', id: 42 }, 'selected');
map.removeFeatureState({ source: 'buildings', sourceLayer: 'building' }); // Every feature in the layer.
```

[Styles and sources](../guide/styles.md) · [API reference](../reference/api.md)
