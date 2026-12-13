# 样式与数据源

[返回首页](../../README.zh-CN.md) · [English](styles.md)

从首页示例的 `viewer` 开始，用下面的样式替换 Liberty。以下代码使用内联 GeoJSON 创建一个带稳定 ID 的圆点。后续拾取示例用这个 ID 设置高亮。

```ts
import { CesiumVectorTileset } from 'cesium-vector-tileset';

const map = new CesiumVectorTileset({
  allowPicking: { circle: true },
  style: {
    version: 8,
    sources: {
      places: {
        type: 'geojson',
        data: {
          type: 'Feature',
          id: 1,
          properties: { name: 'Barcelona' },
          geometry: { type: 'Point', coordinates: [2.17, 41.39] },
        },
      },
    },
    layers: [{
      id: 'cities',
      type: 'circle',
      source: 'places',
      paint: {
        'circle-radius': 12,
        'circle-color': ['case', ['boolean', ['feature-state', 'selected'], false], '#ff7834', '#00756c'],
      },
    }],
  },
});
await map.whenReady();
viewer.scene.primitives.add(map);
```

`source` 指向样式中定义的数据源。使用矢量瓦片时，还要把 `source-layer` 设为瓦片内的图层名。GeoJSON 图层省略 `source-layer`。完整的样式文件见[样式示例](https://github.com/vesiumjs/cesium-vector-tileset/tree/main/src/styles)。

## 切换样式

用 `setStyle()` 移除城市图层时，未变化的数据源可以复用已加载的瓦片。

```ts
map.errorEvent.addEventListener(error => console.error(error));
const nextStyle = {
  ...map.styleSpec,
  layers: map.styleSpec.layers.filter(layer => layer.id !== 'cities'),
};
map.setStyle(nextStyle);
```

初始化失败时，`fromUrl()` 和 `whenReady()` 返回的 Promise 会被拒绝。初始化后，监听 `errorEvent` 获取资源与样式错误。`setStyle()` 遇到无效样式会保留原样式。切换瓦片格网会直接抛出异常，需要新建地图。

## 带鉴权的请求

将示例中的域名替换为受信任的瓦片服务地址。请勿把访问令牌放进演示页面的分享链接。

使用 `transformRequest` 为指定域名添加请求头。返回 `undefined` 会保留原请求。该选项适用于样式、数据源、瓦片、雪碧图、字体和图片。

```ts
function loadPrivateMap(styleUrl: string, token: string) {
  return CesiumVectorTileset.fromUrl(styleUrl, {
    transformRequest: url => url.startsWith('https://tiles.example.com/')
      ? {
          url,
          headers: { Authorization: `Bearer ${token}` }
        }
      : undefined,
  });
}
```

## 图标与图案

按样式引用的名称注册图片。传入未预乘的 RGBA 像素，如 Canvas 的 `ImageData`。

```ts
const canvas = document.createElement('canvas');
canvas.width = canvas.height = 64;
const context = canvas.getContext('2d')!;
function marker(color: string) {
  context.fillStyle = color;
  context.fillRect(0, 0, 64, 64);
  return context.getImageData(0, 0, 64, 64);
}
map.addImage('marker', marker('#00756c'), { pixelRatio: 2 });
map.updateImage('marker', marker('#ff7834'));
map.removeImage('marker');
```

注册图片后，符号图层可将 `icon-image` 设为 `marker`。上例最后一行演示如何在不再使用时释放图片。

## 数据署名

请遵守数据提供方的署名要求。地图默认在画面上显示当前可见数据源在样式或 TileJSON 中声明的 `attribution`。设置 `showCreditsOnScreen: false` 可将署名移至 Cesium 的数据署名弹窗。缺少署名时请自行补充。

[拾取与高亮](../guide/interaction.zh-CN.md) · [API 参考](../reference/api.zh-CN.md) · [样式兼容性](../reference/compatibility.zh-CN.md)
