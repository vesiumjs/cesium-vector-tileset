# Cesium 矢量瓦片领域术语

本项目参考 MapLibre GL JS 的代码与设计，在 Cesium 场景中加载 MVT 与 MLT 矢量瓦片，并按 MapLibre 的样式语义绘制。本表统一瓦片选取、发布与渲染资源的称谓；括号中是对应的代码标识，路径相对 `packages/cesium-vector-tileset/src/`。

## 瓦片与内容

**瓦片（Tile）**：一个数据源在某个 z/x/y 位置的已加载内容，包含解析后的图层数据、纹理图集与要素索引。代码：`Tile`（`tile/tile.ts`），坐标为 `OverscaledTileID`。

**图层桶（Bucket）**：一个样式图层在一块瓦片内的几何与要素数据。代码：`Bucket`（`data/bucket.ts`）。
_避免_：把 Bucket 称为可见瓦片或 Cesium Primitive。

**可视覆盖（Covering）**：把地球实际渲染的范围映射到一个数据源后得到的理想瓦片集合，其中的瓦片可能尚未加载。代码：`TileCovering`（`tile/tile-pyramid.ts`），由 `SceneTileCovering`（`render/scene/scene-tile-covering.ts`）观察相机与地球得到。
地球已渲染的矩形限定搜索区域。三维视锥裁剪分别检查椭球面和对应地形块的高程范围。瓦片级别由数据源的 LOD（`SourceTileLod`）与 zoom 范围决定。
_避免_：把 Covering 称为已绘制的瓦片集合；把 Cesium 的屏幕空间误差当作选级依据。

**瓦片格网（Tile grid / world）**：瓦片 z/x/y 与地理位置之间的对应关系，由样式的 `projection` 选择，同一地图内所有数据源共用。内置 Web Mercator 与 EPSG:4326，其他投影通过 `CesiumVectorTileset.addProjection` 注册。格网只决定瓦片的选取与放置；地图缩放级别和像素度量始终按 Web Mercator 计算。瓦片 ID 带有所属格网，Worker 按请求中的格网描述重建它。代码：`WorldCoordinateHelper`、`CRS`、`TileMatrixSet`（`geo/world-coordinate-helper.ts`），名称解析在 `geo/projection-registry.ts`。
_避免_：把格网称为 Cesium 的 TilingScheme 或场景模式（scene mode）。

**可渲染瓦片（Renderable tile）**：当前有数据、可用于覆盖视口的瓦片。加载或缩放期间，父级或子级瓦片可以代替理想瓦片。代码：`TilePyramid.getRenderableIds()`。

**活动瓦片（Active tile）**：仍参与数据源调度的瓦片，包括加载中的理想瓦片、父子替代瓦片和等待淡出的瓦片。活动不等于可见或可绘制。代码：`ActiveTiles`（`tile/active-tiles.ts`）。

## 发布与资源所有权

**发布任务（Publish job）**：把一块可渲染瓦片的内容准备成场景资源、再提交给渲染轨道的一次工作。代码：`PublishJob`，由 `TilePublishQueue`（`render/scene/tile-publish-queue.ts`）调度。

**瓦片代次（Tile generation）**：同一数据源、同一坐标下，一份特定内容与样式产生的场景结果。重载时，同一瓦片可以同时有旧代次和正在构建的新代次。代码：`TileGeneration`（`render/scene/tile-generation.ts`）。

**发布阶段（Publication stage）**：一次提交到达的边界。代码：`TilePublishResult.stage`，取值 `'surface' | 'lines' | 'vector' | 'pattern' | 'symbol' | 'complete'`。`'surface'` 先提交面；线、圆点和挤出在之后的细节阶段（`'lines'`、`'vector'`）追加到同一代次；图案与符号各自提交。代次已完成的部分记在 `TileGeneration.publication`（`vector: 'pending' | 'surface' | 'complete'`，`pattern`、`symbol` 为布尔值）；`vector` 完成不代表符号已发布。从退役缓存恢复时，未完成的细节阶段在原代次上继续，已完成的几何保持身份。

**场景瓦片（Scene tile）**：已提交瓦片在场景中的身份记录，保存数据源、瓦片坐标、存活状态和当前与上一代次；拾取索引随代次保存。同一场景瓦片的几何资源可以分布在多条渲染轨道上。代码：`SceneTile`（`render/scene/tile-residency.ts`）；身份键为 `SceneTileId`（数据源 ID 与 `OverscaledTileID.key` 以 `/` 连接，只由 `render/scene/scene-tile-id.ts` 的 `sceneTileId` 构造）。

**渲染轨道（Render track）**：按内容类别管理场景资源及其生命周期的渲染器，共四条：`VectorTileRenderer`（实色矢量）、`RasterTileRenderer`、`PatternTileRenderer`、`SymbolTileRenderer`。
_避免_：把轨道称为样式图层；一条轨道绘制多个图层。

**绘制批次（Draw batch）**：能独立提交给 Cesium 的一组几何，属于同一个样式图层。一个图层在不同瓦片上可以有多个批次；多个图层可以共享 bucket 几何，但绘制顺序不同时不能合成不可拆的批次。代码：`DrawBatch`（`render/scene/draw-batch.ts`）。

**退役瓦片（Retired tile）**：已离开当前场景、但几何资源暂留以供缩放回退或淡出的瓦片。代码：`RetiredPool`（`render/scene/retired-pool.ts`）。

**瓦片驻留（Tile residency）**：决定可渲染瓦片及其替代瓦片何时显示、退役或从退役缓存恢复；它不选择理想瓦片，也不构建几何。代码：`TileResidency`（`render/scene/tile-residency.ts`）。

**替换交接（Replacement handoff）**：替代内容准备好并可绘制后，再释放仍在显示的旧内容；面与符号分别交接，符号的准备包括完整的碰撞排布。代码：`SceneCollections.replaceWhenReady`（`render/scene/scene-collections.ts`）。

**符号排布代次（Placement generation）**：针对一个冻结视图和一组符号内容算出的完整碰撞可见性结果。新排布未完成前，不替换正在显示的完整结果。代码：`SymbolPlacementGeneration`、`SymbolPlacementPass`（`render/symbol/symbol-placement-pass.ts`）。

**符号动态属性（Symbol dynamic attributes）**：每个瓦片代次独立持有的屏幕偏移与不透明度数组，排布、沿线投影与 GPU 几何共用这份数据；Worker 几何的提取缓存不持有它们。代码：`SymbolPrimitiveGeometry.dynamics`、`.opacities`（`render/symbol/symbol-geometry.ts`）。

**地面背景（Ground background）**：`background` 图层的绘制批次，使用 Cesium 地球深度遮罩，与瓦片加载无关；参与样式绘制顺序，允许多个背景或排在其他图层之后。代码：`BackgroundGround`（`render/scene/background-ground.ts`）。

**发布轨道（Publish track）**：发布队列交替推进的两类工作，`'surfaces'`（面、线、图案等地表内容）与 `'symbols'`，避免一类长期占用帧预算。代码：`PublishTrack`（`render/scene/tile-publish-queue.ts`）。
_避免_：与渲染轨道混称。

**构建优先级（Build priority）**：资源准备工作获得处理的先后顺序，决定内容何时可绘制。同一发布轨道内先按发布阶段，再按瓦片与视点的距离排序；视点由 `viewPriority`（`render/scene/view-priority.ts`）给出。

**样式绘制顺序（Style paint order）**：样式图层最终的叠放关系，与资源完成构建的先后无关。代码：`RenderLayerIndex`（`render/scene/render-layer-index.ts`）提供的 `layerOrder`。

**贴地（Drape）**：三维模式下，普通面通过 `render/scene/draped-surface-pass.ts` 贴合地形或 3D Tiles。线、轮廓、圆点、图案、栅格和挤出通过 `render/scene/terrain-atlas.ts` 在顶点处采样地形。以上行为由 `heightReference` 控制。符号锚点独立采样地形。

## 缩放与样式

**地图缩放级别（Map zoom）**：样式表达式使用的连续缩放级别；0 级世界宽 512 像素，与数据源瓦片尺寸无关。由 Cesium 相机推算，代码：`CameraFocus.zoom`（`render/scene/camera-focus.ts`）。
_避免_：把 style zoom 与 source zoom 混称。

**数据源选取级别（Source zoom）**：为一个数据源选瓦片时使用的整数缩放级别，受该数据源的瓦片尺寸与 zoom 范围约束。代码：`mapZoomToSourceZoom`（`render/scene/covering.ts`）、`SourceTileLod`（`render/scene/source-tile-lod.ts`）。
