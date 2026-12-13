# 瓦片格网与投影

[返回首页](../../README.zh-CN.md) · [English](projections.md)

从 1.x 升级时，请注意 2.0.0 调整了拾取结果的字段。迁移方法见[更新日志](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/CHANGELOG.md)。

同一地图的所有数据源共用一种瓦片格网。格网决定瓦片的选取与位置，样式缩放和像素尺寸始终按 Web Mercator 计算。

默认格网为 Web Mercator（EPSG:3857）。`mercator`、`globe` 和 `vertical-perspective` 都使用这个格网。要选择其他格网，请将 `projection.type` 设为字符串。使用投影表达式时会发出警告并回退到默认格网。

## EPSG:4326

经纬度瓦片使用内置的 `EPSG:4326` 格网。示例样式设置了 `projection: { type: 'EPSG:4326' }`。

```ts
const map = await CesiumVectorTileset.fromUrl(
  'https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/src/styles/esri-wgs84.json',
);
viewer.scene.primitives.add(map);
```

这种格网的 0 级是一块 360° 的正方形，上边在北纬 90°，只有上半部分有数据，与 MapLibre 的瓦片矩阵集 `{ origin: [-180, 90], extentAtZoom0: 360 }` 相同。因此，常见经纬度切片服务的 2×1 起始级在这里是 1 级，应设置 `minzoom: 1`。如果服务把这一级编号为 0，请在 `transformRequest` 中把 `z` 改写为 `z - 1`。

## 其他投影

创建地图前，先注册自定义格网。以下示例用 [proj4](https://www.npmjs.com/package/proj4) 在主线程中转换坐标，请先运行 `pnpm add proj4`。Worker 已内置 proj4。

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
    version: 8,
    sources: {
      center: {
        type: 'geojson',
        data: { type: 'Point', coordinates: [114, 30] },
      },
    },
    layers: [{ id: 'point', type: 'circle', source: 'center' }],
    projection: { type: 'EPSG:4547' }
  },
});
await map.whenReady();
viewer.scene.primitives.add(map);
```

格网名称必须带冒号，例如 `EPSG:4547`。`CesiumVectorTileset.removeProjection(name)` 注销格网，已经使用它的地图不受影响。内置格网不能添加或移除。样式引用未注册的格网时会加载失败。

地图创建后不能更换格网。新样式选择了其他格网时 `setStyle()` 会抛出错误，需要新建地图。要同时显示 Web Mercator 和其他格网，请使用两个地图。

## 使用限制

- 瓦片地址可以使用 `{bbox}`，展开为格网单位的瓦片范围 `minX,minY,maxX,maxY`。在 EPSG:4326 下是经度在前、纬度在后。WMS 1.3.0 的 EPSG:4326 要求纬度在前，这时应改用 `CRS:84`。`{bbox-epsg-3857}` 只能用于 Web Mercator。
- GeoJSON 数据源会投影到格网中，线段在格网平面内是直线，与 MapLibre 一致。
- 自定义格网不跨日期变更线循环。投影有效范围之外的数据无法正确放置。
- 在二维和 Columbus View 中，很大的自定义格网瓦片在弯曲边缘处对线和轮廓的裁剪是近似的。

[接入与部署](../guide/setup.zh-CN.md) · [样式与数据源](../guide/styles.zh-CN.md)
