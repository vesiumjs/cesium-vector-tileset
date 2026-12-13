# cesium-vector-tileset [![npm 版本](https://img.shields.io/npm/v/cesium-vector-tileset.svg)](https://www.npmjs.com/package/cesium-vector-tileset)

[English](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/README.md) | 简体中文

用 MapLibre 样式在 Cesium 中绘制矢量地图。将地图作为一个图元加入场景，浏览道路、建筑和标注，点击查看要素属性。

[在线演示](https://vesiumjs.github.io/cesium-vector-tileset/?preset=barcelona&source=liberty&mode=3d) · [API 参考](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/reference/api.zh-CN.md) · [样式兼容性](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/reference/compatibility.zh-CN.md) · [更新日志](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/CHANGELOG.md)

点击截图即可体验对应场景。

|                                                                                                        巴塞罗那 · 海岸街区                                                                                                         |                                                                                                           曼哈顿 · 三维建筑                                                                                                           |                                                                                                          勃朗峰 · 山谷地形                                                                                                          |
| :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: | :-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: |
| [![巴塞罗那 · 海岸街区](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-barcelona-overview.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=barcelona&source=liberty&mode=3d) |  [![曼哈顿 · 三维建筑](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-manhattan-buildings.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=manhattan&source=buildings&mode=3d)  | [![勃朗峰 · 山谷地形](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-mont-blanc.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=mont-blanc&source=liberty&mode=3d&terrain=1) |
|                                                                                                           上海 · 黄浦江                                                                                                            |                                                                                                          阿姆斯特丹 · 运河区                                                                                                          |                                                                                                           伦敦 · 泰晤士河                                                                                                           |
|      [![上海 · 黄浦江](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-shanghai-river.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=shanghai&source=liberty&mode=3d)       | [![阿姆斯特丹 · 运河区](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-amsterdam-buildings.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=amsterdam&source=buildings&mode=3d) |       [![伦敦 · 泰晤士河](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-london-bridge.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=london&source=liberty&mode=3d)        |
|                                                                                                           巴黎 · 道路网                                                                                                            |                                                                                                            伦敦 · 二维地图                                                                                                            |                                                                                                           全球 · 三维地球                                                                                                           |
|         [![巴黎 · 道路网](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-paris-streets.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=paris&source=bright&mode=3d)         |          [![伦敦 · 二维地图](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-london-2d.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=london&source=positron&mode=2d)          |        [![全球 · 三维地球](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-world-overview.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=world&source=world&mode=3d)         |

在演示中选择场景、样式和视图后，点击「复制预设链接」即可分享。打开链接时，相机会回到预设位置。

- 在三维地球、二维地图和哥伦布视图之间切换。
- 组合矢量瓦片、GeoJSON 和栅格影像，用样式表达式控制外观。
- 自动避让重叠的文字与图标，通过 Cesium 拾取要素。
- 在三维场景中叠加地形和建筑。不同图层的贴地方式见[地形与遮挡](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/guide/terrain.zh-CN.md)。

从 1.x 升级时，请注意 2.0.0 调整了拾取结果的字段。迁移方法见[更新日志](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/CHANGELOG.md)。

## 安装

```bash
pnpm add cesium@^1.146.0 cesium-vector-tileset
```

需要 Cesium 1.146 或更高的 1.x 版本。Viewer 和本库应共用一份 Cesium。请先配置 Cesium 静态资源，详见[接入与部署](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/guide/setup.zh-CN.md)。

## 快速开始

以下示例用 OpenFreeMap 的 Liberty 样式展示巴塞罗那市中心。已有 Viewer 时，可直接使用最后三行加载地图。

```html
<div id="map" style="position: fixed; inset: 0"></div>
```

```ts
import { Cartesian3, Viewer } from 'cesium';
import { CesiumVectorTileset } from 'cesium-vector-tileset';
import 'cesium/Build/Cesium/Widgets/widgets.css';

const viewer = new Viewer('map', {
  baseLayer: false,
  baseLayerPicker: false,
  geocoder: false,
  timeline: false,
  animation: false,
  navigationInstructionsInitiallyVisible: false,
});
viewer.camera.setView({
  destination: Cartesian3.fromDegrees(2.17, 41.39, 12000),
});

const styleUrl = 'https://tiles.openfreemap.org/styles/liberty';
const map = await CesiumVectorTileset.fromUrl(styleUrl, { allowPicking: true });
viewer.scene.primitives.add(map);
```

`fromUrl()` 在样式初始化后返回。加入场景后，地图按视野加载瓦片。示例启用了拾取，默认配置下拾取关闭。

## 常用操作

修改当前样式时，传入新的样式对象。下面的示例隐藏所有文字和图标，保留其余图层。

```ts
const style = map.styleSpec;
map.setStyle({
  ...style,
  layers: style.layers.filter(layer => layer.type !== 'symbol'),
});
```

在 Cesium 的点击回调中用 `viewer.scene.pick(position)?.id` 读取要素。需要高亮时，先在样式中设置 `feature-state` 表达式，详见[拾取与高亮](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/guide/interaction.zh-CN.md)。

用 `map.show = false` 临时隐藏地图。使用默认图元集合时，`viewer.scene.primitives.remove(map)` 会移除并销毁地图。

要在三维场景中启用贴地，请先配置 Cesium 地形，再在创建地图时传入 `heightReference: HeightReference.CLAMP_TO_GROUND`。

## 支持范围

| 类别     | 支持情况                                                                     |
| -------- | ---------------------------------------------------------------------------- |
| 数据源   | MVT、MLT、GeoJSON、栅格瓦片、图片、视频和 Canvas                             |
| 样式图层 | `background`、`fill`、`line`、`circle`、`symbol`、`fill-extrusion`、`raster` |
| 地形     | 由 Cesium 提供高程。只有普通面可贴合 3D Tiles                                |
| 不支持   | `raster-dem`、`heatmap`、`hillshade`、`color-relief`、`line-gradient`        |

## 使用指南

[接入与部署](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/guide/setup.zh-CN.md) · [样式与数据源](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/guide/styles.zh-CN.md) · [拾取与高亮](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/guide/interaction.zh-CN.md)

[地形与遮挡](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/guide/terrain.zh-CN.md) · [瓦片格网与投影](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/guide/projections.zh-CN.md) · [API 参考](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/reference/api.zh-CN.md) · [样式兼容性](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/reference/compatibility.zh-CN.md)

[样式示例](https://github.com/vesiumjs/cesium-vector-tileset/tree/main/src/styles) · [参与开发](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/AGENTS.md) · [开发文档](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/development/README.md) · [GitHub Issues](https://github.com/vesiumjs/cesium-vector-tileset/issues)

## 许可与数据

本项目采用 [MIT 许可](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/LICENSE)，使用 Cesium 渲染，并改编了 MapLibre GL JS 的部分代码。发布包附带第三方声明。

请按数据提供方的要求展示署名。演示和截图使用的数据来自 [OpenFreeMap](https://openfreemap.org/)、[OpenMapTiles](https://openmaptiles.org/)、© [OpenStreetMap](https://www.openstreetmap.org/copyright) 贡献者和 [MapLibre demo tiles](https://demotiles.maplibre.org/)。 地形示例使用 ArcGIS 全球高程。
