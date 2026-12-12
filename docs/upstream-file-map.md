# 与 MapLibre GL JS 源码的文件对应

本项目移植了 MapLibre GL JS 的样式、瓦片、Worker 与符号处理，文件名统一改为 `kebab-case`（如 `style_layer/` → `style-layer/`、`symbol_bucket.ts` → `symbol-bucket.ts`）。目录和基名都能直接对上的文件不再列出，下表只记录改名、移动或拆分的文件，供同步上游时查找。参考版本是根 `package.json` 开发依赖中 `maplibre-gl` 的版本，源码在 `node_modules/maplibre-gl/src/`。

`render/`、`render/scene/`、`tileset-*`、`cesium-internals.ts` 与 `render/symbol/symbol-camera-filter.ts` 负责 Cesium 渲染、调度、公开入口和 Cesium 内部接口，是本项目自有实现，没有上游对应文件。

## 改名或拆分

| 本项目 | MapLibre | 差异 |
| --- | --- | --- |
| `worker/worker-channel.ts`（`WorkerChannel`） | `util/actor.ts`（`Actor`） | 每个通道持有自己的 `TransferRegistry`；增加取消与失败传播 |
| `worker/messages.ts` | `util/actor_messages.ts` | 消息类型表 `RequestResponseMessageMap` 保持上游形状 |
| `worker/transfer-registry.ts`、`worker/tile-transfer.ts`、`worker/transferables.ts` | `util/web_worker_transfer.ts` | 全局注册表改为按通道实例；瓦片可传输类型的注册集中在 `tile-transfer.ts` |
| `worker/tile-worker.ts` | `source/worker.ts` | Worker 端消息路由；入口为 `worker/tile.worker.ts` |
| `worker/dispatcher.ts`、`worker/worker-pool.ts` | `util/dispatcher.ts`、`util/worker_pool.ts`、`util/global_worker_pool.ts` | 从 `util/` 移到 `worker/` |
| `tile/tile-pyramid.ts`（`TilePyramid`） | `tile/tile_manager.ts`（`TileManager`） | 理想瓦片来自 Cesium 可视覆盖（见 `CONTEXT.md`） |
| `tile/active-tiles.ts`（`ActiveTiles`） | `tile/tile_manager_in_view_tiles.ts`（`InViewTiles`） | |
| `tile/tile-fade.ts` | `tile/tile_manager_raster.ts` | 只移植 `updateFadingTiles` |
| `assets/glyph-source.ts`（`GlyphSource`） | `render/glyph_manager.ts`（`GlyphManager`） | |
| `assets/style-images.ts`（`StyleImages`） | `render/image_manager.ts`（`ImageManager`） | |
| `assets/dash-atlas.ts`（`DashAtlas`） | `render/line_atlas.ts`（`LineAtlas`） | |
| `assets/glyph-atlas.ts`、`assets/image-atlas.ts` | `render/glyph_atlas.ts`、`render/image_atlas.ts` | 从 `render/` 移到 `assets/` |
| `geo/world-coordinate-helper.ts`（`CRSWorld`、`CRS`、`TileMatrixSet`） | `geo/projection/crs.ts`（`CRSWorldCoordinateHelper`）、`geo/projection/tile_matrix_set.ts` | 合并为一个文件，另含 Web Mercator 与内置 EPSG:4326 格网 |
| `geo/projection-registry.ts` | `geo/projection/projection_crud.ts` | 注册表按名称保存格网；`mercator`、`globe`、`vertical-perspective` 都解析为 Web Mercator |
| `util/events.ts` | `ui/events.ts` | 只保留样式、数据源与缺图事件 |

## 移动目录

| 本项目 | MapLibre |
| --- | --- |
| `geo/intersection-tests.ts`、`geo/world-bounds.ts` | `util/intersection_tests.ts`、`util/world_bounds.ts` |
| `source/geojson-reproject.ts` | `util/geojson_reproject.ts` |
| `style/resolve-tokens.ts` | `util/resolve_tokens.ts` |
| `symbol/find-pole-of-inaccessibility.ts`、`symbol/script-detection.ts`、`symbol/verticalize-punctuation.ts` | `util/` 下同名文件 |
