# 与 MapLibre GL JS 源码的文件对应

本项目移植 MapLibre GL JS 的样式、瓦片、Worker 与符号处理。文件名统一为 `kebab-case`（`style_layer/` → `style-layer/`、`symbol_bucket.ts` → `symbol-bucket.ts`），目录与基名对应时不再列出。下表只记录改名、移动或拆分的文件，供同步上游时查找对应实现。参考版本为根 `package.json` 中开发依赖 `maplibre-gl` 的版本，源码位于 `node_modules/maplibre-gl/src/`。

`render/`、`render/scene/` 与 `tileset-*` 等 Cesium 渲染、调度和公开入口是本项目自有实现，没有上游对应文件。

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
| `util/events.ts` | `ui/events.ts` | 只保留样式、来源与缺图事件 |

## 移动目录

| 本项目 | MapLibre |
| --- | --- |
| `geo/intersection-tests.ts`、`geo/world-bounds.ts` | `util/intersection_tests.ts`、`util/world_bounds.ts` |
| `style/resolve-tokens.ts` | `util/resolve_tokens.ts` |
| `symbol/find-pole-of-inaccessibility.ts`、`symbol/script-detection.ts`、`symbol/verticalize-punctuation.ts` | `util/` 下同名文件 |
