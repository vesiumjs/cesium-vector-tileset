# cesium-vector-tileset [![npm 版本](https://img.shields.io/npm/v/cesium-vector-tileset.svg)](https://www.npmjs.com/package/cesium-vector-tileset)

[English](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/README.md) | 简体中文

在 Cesium 里显示矢量地图。用 MapLibre 样式绘制道路、水系、文字、图标和建筑，与场景中的其他内容一起显示，支持三维地球、二维地图和 Columbus View。

[在线演示](https://vesiumjs.github.io/cesium-vector-tileset/) · [样式示例](https://github.com/vesiumjs/cesium-vector-tileset/tree/main/src/styles) · [GitHub](https://github.com/vesiumjs/cesium-vector-tileset)

## 示例

点击图片，在演示中打开相同的场景、样式和视图；在演示里三者都可以单独切换。

| 典型场景                                                                                                                                                                                                                                | 更多场景                                                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [![巴塞罗那 · 城区俯视](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-barcelona-overview.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=barcelona&source=liberty&mode=3d)      | [![曼哈顿 · 高层建筑](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-manhattan-buildings.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=manhattan&source=buildings&mode=3d) |
| [![伦敦 · 河流与桥梁](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-london-bridge.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=london&source=liberty&mode=3d)                | [![全球 · 地球视图](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-world-overview.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=world&source=world&mode=3d)                |
| [![阿姆斯特丹 · 运河街区](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-amsterdam-buildings.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=amsterdam&source=buildings&mode=3d) | [![巴黎 · 放射路网](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-paris-streets.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=paris&source=bright&mode=3d)                |
| [![上海 · 滨江高层](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-shanghai-river.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=shanghai&source=liberty&mode=3d)               | [![伦敦 · 二维地图](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-london-2d.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=london&source=positron&mode=2d)                 |

## 安装

```bash
pnpm add cesium@^1.146.0 cesium-vector-tileset
```

本库要求 Cesium 1.146 及以上的 1.x 版本，测试基于 1.146.0。本库与 Viewer 需要使用同一份 Cesium。Cesium 的静态资源照常部署；使用 Vite 时可以用 `unplugin-cesium`，参见演示的[配置](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/vite.config.ts)。

## 快速开始

```html
<div id="map" style="height: 100vh"></div>
```

```ts
import { Viewer } from 'cesium';
import { CesiumVectorTileset } from 'cesium-vector-tileset';
import 'cesium/Build/Cesium/Widgets/widgets.css';

const viewer = new Viewer('map', { baseLayer: false });
const map = await CesiumVectorTileset.fromUrl('https://tiles.openfreemap.org/styles/liberty');
viewer.scene.primitives.add(map);
```

`fromUrl()` 加载样式，地图可以加入场景时返回；之后瓦片随相机移动加载。地图就是普通的 Cesium primitive，可以加入任何场景，相机仍由你的应用控制。

## 样式

在[支持范围](#支持范围)内，任何 MapLibre 版本 8 样式都可以使用。除了用 `fromUrl()` 从地址加载，也可以把样式对象传给构造函数，再等待加载完成：

```ts
const map = new CesiumVectorTileset({ style });
await map.whenReady();
```

完整的样式写法可以参考[样式示例](https://github.com/vesiumjs/cesium-vector-tileset/tree/main/src/styles)。矢量图层的 `source-layer` 要与瓦片中的图层名一致；样式、瓦片、图标和字体所在的服务器需要允许跨域访问。

随时可以换成另一份样式，没有变化的数据源会保留已加载的瓦片：

```ts
map.setStyle(nextStyle);
```

## 错误处理

样式无法加载或初始化时，`fromUrl()` 和 `whenReady()` 返回的 Promise 会被拒绝。此后的样式、数据源和瓦片错误通过 `errorEvent` 报告：

```ts
map.errorEvent.addEventListener(error => console.error(error));
```

`setStyle()` 遇到无效样式时，通过 `errorEvent` 报告，并继续使用当前样式。

## 常用操作

```ts
map.show = false; // 隐藏地图，但不移除。
const loading = !map.tilesLoaded; // 可见瓦片仍在加载时为 true。
const stats = map.stats(); // 瓦片、绘制和显存统计。
map.setGpuMemoryBudgetBytes(512 * 1024 * 1024); // 默认 256 MiB。
```

**带鉴权的请求。** `transformRequest` 会在样式、数据源、瓦片、雪碧图、字体和图片请求发出前改写它们；返回 `undefined` 则按原样发送：

```ts
const map = await CesiumVectorTileset.fromUrl(styleUrl, {
  transformRequest: url => url.startsWith('https://tiles.example.com/')
    ? {
        url,
        headers: { Authorization: `Bearer ${token}` }
      }
    : undefined,
});
```

**图片。** 样式按名称引用的图标和图案可以自行添加。像素为未预乘的 RGBA，例如 canvas 的 `ImageData`：

```ts
const { width, height, data } = canvas.getContext('2d')!.getImageData(0, 0, 64, 64);
map.addImage('marker', { width, height, data }, { pixelRatio: 2 });
map.updateImage('marker', nextImageData); // 尺寸须与原图相同。
map.removeImage('marker');
```

**要素状态。** 为单个要素设置状态值，供绘制属性中的 `["feature-state", ...]` 表达式读取，例如高亮拾取到的要素。修改后重新绘制，不重新加载瓦片。矢量数据源须给出 `sourceLayer`，GeoJSON 数据源不能给出。须在样式加载后调用；目标无效时通过 `errorEvent` 报告。

```ts
map.setFeatureState({ source: 'buildings', sourceLayer: 'building', id: 42 }, { selected: true });
map.getFeatureState({ source: 'buildings', sourceLayer: 'building', id: 42 }); // { selected: true }
map.removeFeatureState({ source: 'buildings', sourceLayer: 'building', id: 42 }, 'selected');
map.removeFeatureState({ source: 'buildings', sourceLayer: 'building' }); // 清除该图层所有要素的状态。
```

**移除地图。** `viewer.scene.primitives.remove(map)` 会同时销毁地图；如果集合创建时设置了 `destroyPrimitives: false`，需要自行调用 `map.destroy()`。

全部配置项和方法见包内的 TypeScript 类型声明。

## 拾取要素

拾取默认关闭。创建地图时可以对所有图层开启，也可以按样式图层类型开启，未列出的类型保持关闭。

```ts
import type { TilesetPickObject } from 'cesium-vector-tileset';

const map = await CesiumVectorTileset.fromUrl(styleUrl, {
  allowPicking: { fill: true, line: true, symbol: true },
});
viewer.scene.primitives.add(map);

const feature = viewer.scene.pick(windowPosition)?.id as TilesetPickObject | undefined;
if (feature?.layerId) {
  console.log(feature.layerId, feature.featureId, feature.properties);
}
```

直接使用 Cesium 的 `scene.pick` 或 `scene.drillPick`，文字和图标同样可以拾取。返回对象的 `id` 包含 `type`、`layerId`、`source`、`properties`，要素有对应信息时还包含 `featureId` 和 `sourceLayer`；栅格图层的 `properties` 为空对象。可配置的类型有 `fill`、`line`、`circle`、`symbol`、`fill-extrusion`、`raster`，面轮廓和图案跟随所属样式图层的类型。

## 贴地形与 3D Tiles

在三维模式下，面图层可以贴在地形或 3D Tiles 上，而不是椭球面上：

```ts
import { HeightReference } from 'cesium';

const map = await CesiumVectorTileset.fromUrl(styleUrl, {
  heightReference: HeightReference.CLAMP_TO_GROUND,
});
```

也可以使用 `CLAMP_TO_TERRAIN` 和 `CLAMP_TO_3D_TILE`。只有普通面会贴地；线、圆点、挤出和面图案仍在椭球高度上绘制。

文字和图标不需要这个选项就会立在地形上。Viewer 配置了地形时，每个符号画在锚点下的地形高度加 `symbol-height-offset` 处，被地形或 3D Tiles 挡住时淡出；`symbol-height-anchor: "absolute"` 改为从椭球面起算偏移量。沿线标注整条使用锚点处的高度，符号不会放到 3D Tiles 上。

## 瓦片格网与投影

同一地图的所有数据源共用一种瓦片格网，由样式的 `projection` 选择。默认是 Web Mercator（EPSG:3857），MapLibre 的 `mercator`、`globe`、`vertical-perspective` 都对应它。只有字符串形式的 `projection.type` 能选择格网；投影表达式（例如随 zoom 过渡的写法）不会选择已注册的格网，地图会输出警告并使用 Web Mercator。

格网只决定加载哪些瓦片、放在哪里。无论使用哪种格网，样式 zoom、像素尺寸和表达式都保持 Web Mercator 下的含义。

### EPSG:4326

经纬度瓦片使用内置的 `EPSG:4326` 格网：

```ts
const map = new CesiumVectorTileset({
  style: {
    version: 8,
    projection: { type: 'EPSG:4326' },
    sources: {
      imagery: {
        type: 'raster',
        tiles: ['https://example.com/4326/{z}/{x}/{y}.png'],
        tileSize: 256,
        minzoom: 1,
      },
    },
    layers: [
      { id: 'imagery', type: 'raster', source: 'imagery' }
    ],
  },
});
await map.whenReady();
```

这种格网的 0 级是一块 360° 的正方形，上边在北纬 90°，只有上半部分有数据，与 MapLibre 的瓦片矩阵集 `{ origin: [-180, 90], extentAtZoom0: 360 }` 相同。因此，常见经纬度切片服务的 2×1 起始级在这里是 1 级，应设置 `minzoom: 1`；如果服务把这一级编号为 0，在 `transformRequest` 中把 `z` 改写为 `z - 1`。

### 其他投影

其他格网需要先注册一次，再创建使用它的地图。示例用 [proj4](https://www.npmjs.com/package/proj4) 构造坐标换算，需要自行安装（`pnpm add proj4`）：本库为 Worker 打包了自己的 proj4，但主线程上的 `projection` 要由你的代码创建。

```ts
import proj4 from 'proj4';

const definition = '+proj=tmerc +lat_0=0 +lon_0=114 +k=1 +x_0=500000 +y_0=0 +ellps=GRS80 +units=m +no_defs';
const converter = proj4('EPSG:4326', definition);

CesiumVectorTileset.addProjection({
  name: 'EPSG:4547',
  definition, // proj4 字符串或 WKT，Worker 据此重建换算。
  projection: {
    forward: ([lng, lat]) => converter.forward([lng, lat]),
    inverse: ([x, y]) => converter.inverse([x, y]),
  },
  // 0 级正方形瓦片的左上角与边长，单位为投影坐标单位。
  tileMatrixSet: {
    origin: [-3500000, 8000000],
    extentAtZoom0: 8000000
  },
});

const map = new CesiumVectorTileset({
  style: {
    ...style,
    projection: { type: 'EPSG:4547' }
  },
});
await map.whenReady();
```

格网名称必须带冒号，例如 `EPSG:4547`。`CesiumVectorTileset.removeProjection(name)` 注销格网，已经使用它的地图不受影响。内置格网不能添加或移除。样式引用未注册的格网时会加载失败。

地图创建后不能更换格网：新样式选择了其他格网时 `setStyle()` 会抛出错误，需要新建地图。要同时显示 Web Mercator 和其他格网，请使用两个地图。

限制：

- 瓦片地址可以使用 `{bbox}`，展开为格网单位的瓦片范围 `minX,minY,maxX,maxY`。在 EPSG:4326 下是经度在前、纬度在后；WMS 1.3.0 的 EPSG:4326 要求纬度在前，这时应改用 `CRS:84`。`{bbox-epsg-3857}` 只能用于 Web Mercator。
- GeoJSON 数据源会投影到格网中，线段在格网平面内是直线，与 MapLibre 一致。
- 自定义格网不跨日期变更线循环；投影有效范围之外的数据无法正确放置。
- 在二维和 Columbus View 中，很大的自定义格网瓦片在弯曲边缘处对线和轮廓的裁剪是近似的。

## 支持范围

本库实现了 MapLibre 版本 8 样式规范的一部分。

### 数据源

| 数据源类型                 | 支持情况   | 说明                                                            |
| -------------------------- | ---------- | --------------------------------------------------------------- |
| `vector`                   | 支持       | MVT、MLT 矢量瓦片。                                             |
| `geojson`                  | 支持       | 内联 GeoJSON 或 GeoJSON 地址。                                  |
| `raster`                   | 支持       | 栅格图片瓦片。                                                  |
| `image`、`video`、`canvas` | 支持       | 带地理坐标的图片、视频和 canvas 内容。                          |
| `raster-dem`               | **不支持** | 样式会加载失败。高程请通过 Cesium 加载，[见下文](#地形与-dem)。 |

### 图层与渲染

| 能力                                   | 支持情况   | 说明                                                                           |
| -------------------------------------- | ---------- | ------------------------------------------------------------------------------ |
| 场景模式                               | 支持       | 三维地球、二维地图、Columbus View。                                            |
| 图层类型                               | 支持       | `background`、`fill`、`line`、`circle`、`symbol`、`fill-extrusion`、`raster`。 |
| 表达式与过滤器                         | 支持       | 包括数据驱动样式、图标和图片图案。                                             |
| 文字                                   | 支持       | 包括双向文字；字体需要包含要显示的字形。                                       |
| 贴地                                   | 部分支持   | 三维模式下的普通面；符号立在地形上，[见上文](#贴地形与-3d-tiles)。             |
| 要素拾取                               | 支持       | 使用 Cesium 的 `scene.pick` 和 `scene.drillPick`，包括文字和图标。             |
| `heatmap`、`hillshade`、`color-relief` | **不支持** | 含这些图层类型的样式会加载失败。                                               |
| `line-gradient`                        | **不支持** | 使用它的样式会加载失败。                                                       |
| `*-layer-blend`                        | 忽略       | `"normal"` 以外的值按 `"normal"` 绘制，并在控制台输出警告。                    |

样式加载失败时，`fromUrl()` 和 `whenReady()` 会拒绝，`errorEvent` 会报告原因。

### 地形与 DEM

把 MapLibre 样式交给本库之前，先删除其中的 `raster-dem` 数据源、引用它们的图层以及 `terrain` 属性，再在 Cesium Viewer 上单独配置地形。

已经是 Cesium 地形格式的数据，用 `CesiumTerrainProvider` 加载。Terrain-RGB、Terrarium 等原始 DEM 瓦片需要由应用自行解码高程，再通过 `CustomHeightmapTerrainProvider` 或自定义的 `TerrainProvider` 赋给 `viewer.terrainProvider`。

## 打包

需要压缩版本时，从 `cesium-vector-tileset/min` 导入。本库按主模块的相对位置加载 Worker 文件，复制发布文件时请把它们放在一起。

## 开发

```bash
pnpm install
pnpm dev
```

贡献与验证约定见 [AGENTS.md](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/AGENTS.md)，版本变化见 [CHANGELOG.md](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/CHANGELOG.md)。可复现的问题请提交到 [GitHub issues](https://github.com/vesiumjs/cesium-vector-tileset/issues)，并附上样式、相机视角和 Cesium 版本。

## 许可与数据

[MIT](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/LICENSE)。项目改编了 MapLibre GL JS 的代码，使用 Cesium 渲染；发布包附带第三方声明。

地图数据遵循各提供方的许可，请按数据提供方的要求展示版权署名。可见图层在当前视野中绘制的数据源，其 `attribution`（来自样式或 TileJSON）会显示为 Cesium 署名（credit）。署名默认显示在画面上；设置 `showCreditsOnScreen: false` 可改为放入 Cesium 的数据署名弹窗。样式未带署名的数据，请自行添加署名。截图和演示使用的数据来自 [OpenFreeMap](https://openfreemap.org/)、[OpenMapTiles](https://openmaptiles.org/)、© [OpenStreetMap](https://www.openstreetmap.org/copyright) 贡献者和 [MapLibre demo tiles](https://demotiles.maplibre.org/)。
