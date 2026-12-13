# 拾取与高亮

[返回首页](../../README.zh-CN.md) · [English](interaction.md)

从 1.x 升级时，请注意 2.0.0 调整了拾取结果的字段。迁移方法见[更新日志](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/CHANGELOG.md)。

## 读取点击位置的要素

沿用首页的 `viewer` 和 `styleUrl`，用下例替换地图加载步骤。拾取默认关闭。设置 `allowPicking: true` 开启全部支持的图层类型，或像下面这样只开启面、线和标注。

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

`scene.pick` 和 `scene.drillPick` 返回的命中对象通过 `id` 提供 `type`、`layerId`、`source`、`properties`，以及可选的 `featureId` 和 `sourceLayer`。栅格图层的 `properties` 为空对象。

可选类型包括 `fill`、`line`、`circle`、`symbol`、`fill-extrusion` 和 `raster`。轮廓与图案跟随所属样式图层。

## 用状态控制颜色

样式加载后，可通过 `["feature-state", ...]` 表达式高亮要素，无需重新加载瓦片。矢量数据源必须指定 `sourceLayer`，GeoJSON 数据源应省略它。无效目标会触发 `errorEvent`。

以下处理函数配合[圆点示例](styles.zh-CN.md)使用。点击圆点将其高亮，点击空白处清除高亮。请用它替换上面的点击处理函数。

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

要恢复 Viewer 默认点击行为，请在替换前用 `getInputAction` 保存原回调，退出交互时用 `setInputAction` 恢复。其他图元也可能返回 `id`，处理前请核对数据源和图层。

## 读取和清除状态

以下示例假设 `buildings` 矢量数据源中有 `building` 图层，且目标要素的 ID 为 `42`。最后一行清除整层状态。

```ts
map.setFeatureState({ source: 'buildings', sourceLayer: 'building', id: 42 }, { selected: true });
map.getFeatureState({ source: 'buildings', sourceLayer: 'building', id: 42 }); // { selected: true }
map.removeFeatureState({ source: 'buildings', sourceLayer: 'building', id: 42 }, 'selected');
map.removeFeatureState({ source: 'buildings', sourceLayer: 'building' }); // 清除该图层所有要素的状态。
```

[样式与数据源](../guide/styles.zh-CN.md) · [API 参考](../reference/api.zh-CN.md)
