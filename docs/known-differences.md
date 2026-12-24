# 已知差异、设计取舍与待优化项

本文记录与 MapLibre GL JS 的已知渲染差异、需要保留的设计及其理由，以及已定位但尚未实施的优化。每条都对应当前代码；修复或推翻某条时同步修改本文。更早的审计与调查记录用 `git log -- docs/` 查看。

## 与 MapLibre 的渲染差异

- **地球模型**：3D 场景把几何放在 Cesium 的 WGS84 椭球上，MapLibre 的 globe 使用半径 6371008.8 m 的球。大范围形状和建筑高度在球面视图中与 MapLibre 有细微差别。
- **投影与绘制分支**：样式 `projection` 的 `mercator`、`globe`、`vertical-perspective` 都只选择 Web Mercator 瓦片格网（`geo/projection-registry.ts`），画面形态由 Cesium 场景模式决定。MapLibre 的 globe 在 zoom 11 到 12 之间过渡为 Mercator 绘制，本库没有这一过渡。
- **样式 zoom**：由 Cesium 相机推算（`render/scene/camera-focus.ts`）。3D 中瓦片选级使用椭球光学焦点。开启地形时，样式缩放、符号透视和圆点投影优先使用中心视线与已加载地形的首个采样交点，包含垂直夸张。没有地形交点或关闭地形时，在椭球切平面上估计距相机最近的可见地面的视深。绘制参考距离最多为该视深的两倍，对应近端与地平线在屏幕上的中点。这是本项目为接近水平的三维相机采用的规则，会改变样式缩放与图层可见性，保留原有瓦片选级。沿视线的离散采样可能漏掉狭窄山脊。计算椭球焦点时取视线与椭球的交点及距离，视线未命中地面时取最近的可见地平线点，对应 MapLibre `VerticalPerspectiveTransform` 的做法，但用实际椭球代替单位球。Columbus View 中视线接近水平时，按 MapLibre 的有限焦点规则（10 km 焦距、89.25° 地平线）计算。
- **拒绝加载的样式**：`heatmap`、`hillshade`、`color-relief` 图层（`style/create-style-layer.ts`）、`raster-dem` 数据源（`source/source.ts`）和 `line-gradient`（`style/validate-style.ts`）都会使样式加载失败。codegen 没有生成 `line-gradient`，带它的线图层无法构造。
- **忽略的属性**：`*-layer-blend` 取 `"normal"` 以外的值时按 `"normal"` 绘制，并输出警告（`style/validate-style.ts`）。
- **贴地范围**：三维模式下，普通面随 `heightReference` 贴合地形或 3D Tiles。线、轮廓、圆点、图案、栅格和挤出随地形采样顶点（`render/scene/terrain-atlas.ts`）。每个可见地形网格在图集中占一页，按经纬度重采样，单边最多 129 个样本。保留地形夸张和挤出高度。陡坡、长边和比采样网格细的地形可能出现穿插或悬空，贴地线、轮廓、圆点、图案面和栅格在颜色与拾取阶段读取当前视锥的地球深度，超过可见地表视距 6% 的片元会被剔除。这个容差用于保留掠过山脊处的要素，距离接近的前后坡仍可能混叠。面和使用深度测试的背景按像素深度变化补偿多重采样误差。Cesium 的 `vectorPolygonRender` 输出非预乘颜色，两条贴地面路径均使用 `ALPHA_BLEND`。挤出几何仍依赖场景的 `globe.depthTestAgainstTerrain`，Demo 打开地形时同步开启它。这些图层不会贴到 3D Tiles 上。
- **符号与地形**：`symbol-height-anchor: "ground"` 时，符号高度是锚点下的地形高度加 `symbol-height-offset`；`"absolute"` 时只用偏移量；没有地形（`EllipsoidTerrainProvider`）时也按偏移量抬升，与 MapLibre 相同。与 MapLibre 的差异：
  - 地形高度取自 Cesium 已经绘制的地形网格（覆盖锚点的最细一级瓦片，`render/scene/terrain-height.ts`），不是 DEM。锚点下还没有绘制的瓦片时高度按 0；更细的网格出现或垂直夸张改变后，最多每 500 ms 一轮重新采样并重新排布（`render/symbol/symbol-renderer.ts`），之前的画面会短暂偏低。符号不贴到 3D Tiles 上。
  - 沿线标注按锚点高度确定透视。地图俯仰模式在当前字形中心和碰撞路径点采样，沿椭球法线抬升字形，保留字形自身的平面。视口俯仰模式投影抬升后的路径顶点，按屏幕距离摆放字形，深度仍取锚点高度。
  - 地形遮挡在顶点着色器中比较锚点与 Cesium 的地球深度（含其后绘制的 3D Tiles），只在启用非椭球地形时进行。完全遮挡的范围是比表面远 2% 到 6% 的相对区间，MapLibre 用随距离平方变宽的深度缓冲区间；从山下看山顶时视线擦过山顶前的坡面，过窄的区间会误遮山顶标注。沿线标注逐字形测试遮挡，MapLibre 按整条标注的锚点。被提升到 OVERLAY 的符号只能读到最近一个视锥的地球深度；对数深度下通常只有一个视锥。
  - 碰撞不考虑地形遮挡，与 MapLibre 相同。Columbus View 沿高度轴抬升；2D 中高度只改变深度。
- **背景**：`background` 是不依赖瓦片加载的地面绘制批次，借助地球深度遮罩跟随地形，并参与样式绘制顺序（`render/scene/background-ground.ts`）。当背景位于样式首层、场景为三维、开启地形深度测试且关闭地球半透明时，在地形分类阶段按地球遮罩绘制，不写入深度，避免把解析后的单个深度与各个多重采样点反复比较。其他背景保留原有的深度测试。
- **文字光晕**：MapLibre 在 `text-halo-width > 1` 时分两遍绘制文字，格式化文字中的内联图片也画两遍，因而偏亮。本库在一个着色器中同时画光晕和文字（`render/symbol/symbol-gpu-resources.ts`），不复制这一行为。
- **自定义格网**：不跨越日期变更线循环；投影有效范围外的数据无法正确放置。2D 和 Columbus View 中，大瓦片弯曲边上的线与轮廓裁剪是近似结果。2D 和 Columbus View 中，非 Web Mercator 格网的栅格瓦片沿用球面网格细分。落在极点上的顶点停在 ±89.9999°（约 11 m）以保留经度（`render/geometry/tile-to-ecef.ts`）：栅格与面只在 2D 和 Columbus View 中这样做，3D 网格仍在极点收拢为一个顶点；线、圆点、符号和挤出在所有场景模式间共用同一份 ECEF 位置，3D 中也停在 ±89.9999°。
- **非等角格网的各向异性**：Worker 的布局以瓦片单位度量。EPSG:4326 等非等角格网中，纬度 φ 处南北向的一个瓦片单位在地面上是东西向的 1/cosφ 倍，因此 `symbol-spacing`、`text-max-angle`、沿线标注的长度检查、GeoJSON 的聚合半径与简化容差在高纬度沿南北向偏大或偏小；数据源 LOD 的 `mercatorScale` 也只按东西向度量，高纬度的南北向分辨率偏低（`render/scene/source-tile-lod.ts`）。MapLibre 在 CRS 平面中平面绘制，没有这一差异。
- **署名**：数据源的 `attribution` 只在可见图层使用该数据源、且它在视野中有可绘制瓦片时显示为 Cesium 署名（`render/scene/source-credits.ts`）。MapLibre 只看图层是否可见，不看视野；Cesium 每个署名单独显示，MapLibre 用 ` | ` 连接成一行。

## 保留的设计及理由

- **贴地面的索引与绘制**（`render/scene/draped-surface-pass.ts`）：Cesium 的多边形着色器逐像素遍历网格单元内的边。地形尚粗时，用地形瓦片作索引范围会把大量矢量边挤进同一单元。面批次按源瓦片建索引，地形细化时复用。连续的未平移面图层可以在同一源瓦片内共享索引。相互覆盖的瓦片保留原顺序。透明面在着色器内连续合成时，颜色可能有舍入差异。普通渲染从地球深度反算经纬度，只在该批次面要素包围盒的投影范围内绘制。按每块相交地形的覆盖范围与夸张后高程单独投影，再合并屏幕范围。相机移动时复用世界坐标顶点。包围盒跨过相机平面且无法从侧面排除时保守覆盖全屏。拾取、缺少深度纹理或场景提交了 3D Tiles 时，仍用地形网格绘制，因为 3D Tiles 会在不透明阶段前改写地球深度。这两条路径在陡坡和粗网格的边界处可能有细微偏差。
- **高程网格采样**（`render/scene/terrain-height.ts`）：已绘制的 `HeightmapTerrainData` 网格按行存储，直接在编码后的纹理坐标中二分查找行列，保留 Web Mercator 纬度方向的不等间距。非规则网格和过渡填补网格仍用三角形空间索引。

| 保留实现 | 已复用的能力 | 仍需本项目实现的语义 |
| --- | --- | --- |
| MapLibre 样式属性与过渡（`style/`） | style-spec 的验证、表达式、过滤器、差异和插值 | 样式运行时、过渡树和 Worker 数据驱动属性的生命周期由本项目持有 |
| 归一化 Mercator 标量（`geo/`） | Cesium 瓦片矩形与包围球 | MapLibre 的世界像素比例和平均地球半径不同于 Cesium 的米制投影，直接替换会改变选级和高度比例 |
| 可暂停的几何准备（`render/geometry/`） | Cesium PrimitivePipeline、坐标编码和 GPU 上传 | 主线程按帧预算分段准备；一次同步处理全部顶点会破坏调度契约 |
| 线连接、符号排布与碰撞（`symbol/`、`render/symbol/`） | point-geometry、gl-matrix、tinyqueue、tiny-sdf、Cesium Primitive | 需要 MapLibre 的连接、端点、沿线文字、格式化文字、数据驱动属性与碰撞语义 |
| Worker 消息与 transfer registry（`worker/`） | 平台 Worker、结构化传输、Cesium 几何 Worker | 需要反向请求 glyph/image/dash、多样式路由、取消和表达式原型恢复 |
| CPU 图集与共享 GPU 纹理（`assets/`） | potpack、Cesium Texture/Material | Worker 布局时没有 GPU context；共享纹理还需要引用计数和版本生命周期 |
| Canvas 数据源的样式扩展（`tileset-options.ts`、`style/validate-style.ts`） | style-spec 的字段、坐标、数据源与图层差异规则 | 上游声明式规范不允许 Canvas 元素；差异计算前先把 DOM 元素换成标量身份，再交给原版算法 |

- **独立的绘制派生命令**（`render/scene/draw-commands.ts`）：样式顺序需要的 pass 和深度状态写在派生命令上，不改 Buffer\*Collection 自己的命令。改动原命令的 pass 会让 Cesium 下次更新时误判混合模式切换。
- **图案的分步构建**（`render/pattern/pattern-renderer.ts`）按帧预算推进面、线和挤出要素，挤出沿用大多边形内部的暂停点。已分组的材质由构建任务持有，取消时释放，完成后交给对应的 Primitive。整块瓦片仍然一次发布。
- **按符号推进的排布预算**（`render/symbol/symbol-placement-pass.ts`）：排布只发布完整结果，这一点与上游一致；预算检查细到每个符号，比上游按 bucket 分段更细。current、prospective 与 handoff 碰撞范围服务于替换交接，不能合成一个全局排布对象。
- **符号高度顶点流**（`render/symbol/symbol-gpu-resources.ts`）：高度按顶点写在 `a_height` 中，地形细化时只覆写这一段缓冲区，不重建 Primitive。实例属性（batch table）不能承载它：未开启拾取时一个 half 只有一个实例，而高度随每个符号变化。`a_offset` 与 `a_pxoffset` 合并成一个 vec4，为它腾出 16 个顶点属性中的一个。
- **小角度正弦展开**（`render/geometry/mercator-translation.ts`、`render/symbol/symbol-gpu-resources.ts`）：部分 GPU 在小角度上的 `sin`/`tanh` 精度不足，误差经地球半径放大成米级位移。|x| < 0.01 时改用级数展开。
- **地球背面遮挡**（`render/line/line-tile-clip.ts`）：排在 3D 图层之后的线和轮廓不受场景深度约束，以便画在建筑上方；地球背面的部分在片元着色器中按椭球单独剔除。
- **跨瓦片线条与山体遮挡**（`render/line/line-batches.ts`、`render/scene/terrain-occlusion.ts`）在三维颜色绘制时合并相邻、同图层且样式一致的短线，按瓦片裁剪。规则高度图还可用于剔除完全被挡住的未合批线段。相机平移时停用这项遮挡判断。适用条件、拾取回退和内存开销见[贴地设计](development/terrain.md#山体遮挡与跨瓦片绘制)。

## 已定位、尚未实施的优化

- 符号 Primitive 以 `asynchronous: false` 创建，`mergeSymbolHalves` 也不限制合并规模；密集瓦片的一次 Cesium 首次更新无法中断，可能超出帧预算（`render/symbol/symbol-gpu-resources.ts`）。
- 符号 `a_opacity` 使用 Float32，上游使用每顶点 uint8；收益取决于不透明度上传在帧中的占比，尚未测量（`render/symbol/symbol-gpu-resources.ts`）。
- 密集道路的线条与虚线描边可能产生大量重复像素覆盖。分段剔除只能跳过不可见区间，仍需测量可见部分的顶点与片元成本（`render/line/line-renderer.ts`）。
- 首次绘制需要启动 Worker、准备资源并链接着色器。Cesium 在 `Primitive.update` 中读取 `vertexAttributes`，可能同步等待着色器链接。三维模式还会创建对数深度的派生程序。预编译需要匹配 Cesium 生成的批表、实例属性和派生定义，升级时还需重新验证。

排查步骤见[通用渲染成本](development/performance.md)和[地形显示与性能排查](development/troubleshooting.md)。具体镜头与测量范围见[验证记录](development/validation.md)。
