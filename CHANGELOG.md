# 更新日志

本文件记录 `cesium-vector-tileset` 包对使用者可见的变化。版本号遵循[语义化版本](https://semver.org/lang/zh-CN/)。

## 2.0.0（2026-12-14）

### 破坏性变更

- **拾取结果只含公开字段。** `scene.pick` / `scene.drillPick` 返回的 `id` 只包含 `type`、`layerId`、`source`、`properties`，以及可用时的 `featureId`、`sourceLayer`，不再带 `tileId`、`featureIndex`、`generationId`、`part`、`symbolIndex`。
  迁移：按 `layerId` 与 `featureId`（或 `properties`）识别要素；类型改用 `TilesetPickObject`，栅格图层可收窄为 `RasterPickObject`，其 `properties` 恒为 `{}`。
- **移除导出类型 `TilePickObject` 与 `PatternPickObject`。** 两者描述的是上面删除的内部字段。
  迁移：改用 `TilesetPickObject`。

### 新增

- 支持 EPSG:4326 与自定义投影瓦片格网。样式 `projection.type` 写格网名称即可选择它；其他投影用 `CesiumVectorTileset.addProjection` / `removeProjection` 注册，新增导出类型 `CRS` 与 `TileMatrixSet`。只有字符串形式的 `projection.type` 会选择已注册的格网，投影表达式不会。瓦片地址新增 `{bbox}` 占位符。
- 符号图层的 `filter` 支持 `["pitch"]` 与 `["bearing"]` 表达式，按 MapLibre 的语义随相机求值。
- 新增 `CesiumVectorTileset.setFeatureState` / `removeFeatureState` / `getFeatureState`，对应 MapLibre `Map` 的同名方法，修改后自动请求重绘、不重新加载瓦片；新增导出类型 `TilesetFeatureIdentifier`。
- 支持 `fill-rounded-corner-distance`。
- 支持 `symbol-height-offset` 与 `symbol-height-anchor`。启用地形时，文字和图标立在 Cesium 已绘制的地形上，被地形或 3D Tiles 挡住时淡出；没有地形时按偏移量抬升。沿线标注根据俯仰对齐方式采样字形位置或投影后的地形路径。符号不贴到 3D Tiles 上。
- 三维场景下，设置 `CLAMP_TO_TERRAIN` 或 `CLAMP_TO_GROUND` 时，线、轮廓、圆点、图案、栅格和挤出会在顶点采样地形高程。陡坡上的长边仍可能穿入地形或悬空。
- 数据源的 `attribution`（来自样式或 TileJSON）显示为 Cesium 署名：只列出可见图层正在视野中绘制的数据源，空白署名与被其他署名包含的署名按 MapLibre 的规则去掉，HTML 经 Cesium 净化后显示。署名默认显示在画面上，新增选项与属性 `showCreditsOnScreen` 可改为放入 Cesium 的数据署名弹窗。
- `*-layer-blend` 取 `"normal"` 以外的值时，按 `"normal"` 绘制并输出警告，样式照常加载。`line-gradient` 仍会使样式加载失败。

### 修复

- 修复山地低角度视图下近景瓦片被提前剔除，导致道路、面和标注成片消失的问题。
- 调整三维低角度视图的绘制参考距离，减轻近景文字、图标和圆点过度放大。
- 修复部分山地场景中的背景漏色，以及地形采样精度不足导致的道路拉伸。

- 样式初始化中被吞掉的错误（例如添加数据源或创建图层时抛出的异常）改为通过 `errorEvent` 报告，`whenReady()` 与 `fromUrl()` 随之拒绝，不再一直等待。
- Worker 中的样式广播与消息注册失败改为通过 `errorEvent` 报告，同一失败只报告一次。

### 其他

- MapLibre GL JS 参考版本升级到 6.22.0，`@maplibre/maplibre-gl-style-spec` 升级到 27。
- 新增运行时依赖 `proj4`，由 Worker 按需加载，用于重建自定义格网的坐标换算。
- Cesium 未写入类型声明的运行时导出集中检查；升级 Cesium 后缺失时，加载模块即报出具名错误。
- 压缩版 Worker 不再打包主线程的请求调度代码，体积减少约 52 KB。

## 1.1.0 及更早

这些版本没有更新日志，变化见 `git log v1.1.0`。
