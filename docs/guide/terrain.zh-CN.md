# 地形与遮挡

[返回首页](../../README.zh-CN.md) · [English](terrain.md)

从 1.x 升级时，请注意 2.0.0 调整了拾取结果的字段。迁移方法见[更新日志](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/CHANGELOG.md)。

从首页示例的 `viewer` 和 `styleUrl` 开始。用下面的代码替换原来的地图加载步骤。Demo 使用同一个 ArcGIS 地形服务。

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

## 选择贴地方式

`heightReference` 仅在三维模式下生效，默认值 `NONE` 保持几何体的椭球高度。

| `HeightReference`  | 普通面              | 线、轮廓、圆点、图案、栅格和挤出 |
| ------------------ | ------------------- | -------------------------------- |
| `CLAMP_TO_TERRAIN` | 贴合地形            | 按顶点采样地形                   |
| `CLAMP_TO_GROUND`  | 贴合地形和 3D Tiles | 按顶点采样地形                   |
| `CLAMP_TO_3D_TILE` | 仅贴合 3D Tiles     | 保持原高度                       |

在陡坡上，两个采样顶点之间的长边可能穿入地形或悬空。要让山体遮住后方的建筑等几何体，可设置 `viewer.scene.globe.depthTestAgainstTerrain = true`。该设置影响整个场景，需由应用开启。

## 文字与图标

文字和图标独立于 `heightReference`。默认高度为锚点处的地形高程加 `symbol-height-offset`。设置 `symbol-height-anchor: "absolute"` 后，偏移量从椭球面算起。符号会在被地形或模型遮挡时淡出，不能贴到 3D Tiles 表面。

沿线标注随地图俯仰时按字形位置采样，随视口俯仰时沿投影后的地形路径排布。地形细化后可能短暂调整高度。低角度透视和样式缩放都会影响屏幕上的符号大小。

## 使用已有高程数据

把 MapLibre 样式交给本库之前，先删除其中的 `raster-dem` 数据源、引用它们的图层以及 `terrain` 属性，再在 Cesium Viewer 上单独配置地形。

已经是 Cesium 地形格式的数据，用 `CesiumTerrainProvider` 加载。Terrain-RGB、Terrarium 等原始 DEM 瓦片需要由应用自行解码高程，再通过 `CustomHeightmapTerrainProvider` 或自定义的 `TerrainProvider` 赋给 `viewer.terrainProvider`。

[瓦片格网与投影](../guide/projections.zh-CN.md) · [样式兼容性](../reference/compatibility.zh-CN.md)
