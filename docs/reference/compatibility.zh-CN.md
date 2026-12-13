# 样式兼容性

[返回首页](../../README.zh-CN.md) · [English](compatibility.md)

从 1.x 升级时，请注意 2.0.0 调整了拾取结果的字段。迁移方法见[更新日志](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/CHANGELOG.md)。

本库实现了 MapLibre 版本 8 样式规范的一部分。

## 数据源

| 数据源类型                 | 支持情况   | 说明                                                            |
| -------------------------- | ---------- | --------------------------------------------------------------- |
| `vector`                   | 支持       | MVT、MLT 矢量瓦片。                                             |
| `geojson`                  | 支持       | 内联 GeoJSON 或 GeoJSON 地址。                                  |
| `raster`                   | 支持       | 栅格图片瓦片。                                                  |
| `image`、`video`、`canvas` | 支持       | 带地理坐标的图片、视频和 canvas 内容。                          |
| `raster-dem`               | **不支持** | 样式会加载失败。高程请通过 Cesium 加载，[地形指南](../guide/terrain.zh-CN.md)。 |

## 图层与渲染

| 能力                                   | 支持情况   | 说明                                                                           |
| -------------------------------------- | ---------- | ------------------------------------------------------------------------------ |
| 场景模式                               | 支持       | 三维地球、二维地图、Columbus View。                                            |
| 图层类型                               | 支持       | `background`、`fill`、`line`、`circle`、`symbol`、`fill-extrusion`、`raster`。 |
| 表达式与过滤器                         | 支持       | 包括数据驱动样式、图标和图片图案。                                             |
| 文字                                   | 支持       | 包括双向文字。字体需要包含要显示的字形。                                       |
| 贴地                                   | 部分支持   | 三维模式支持地形，只有普通面支持贴 3D Tiles，[地形指南](../guide/terrain.zh-CN.md)。    |
| 要素拾取                               | 支持       | 使用 Cesium 的 `scene.pick` 和 `scene.drillPick`，包括文字和图标。             |
| `heatmap`、`hillshade`、`color-relief` | **不支持** | 含这些图层类型的样式会加载失败。                                               |
| `line-gradient`                        | **不支持** | 使用它的样式会加载失败。                                                       |
| `*-layer-blend`                        | 忽略       | `"normal"` 以外的值按 `"normal"` 绘制，并在控制台输出警告。                    |

## 从现有样式迁移

先检查数据源和图层类型，再检查绘制属性。删除不支持的数据源时，也要移除引用它的图层。请把高程配置移到 Cesium。

加载失败时，检查 `fromUrl()` 或 `whenReady()` 的拒绝原因。样式加载后请监听 `errorEvent`，以便区分瓦片请求、字体或样式错误。

[样式与数据源](../guide/styles.zh-CN.md) · [地形与遮挡](../guide/terrain.zh-CN.md) · [瓦片格网与投影](../guide/projections.zh-CN.md)
