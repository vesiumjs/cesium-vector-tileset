# 接入与部署

[返回首页](../../README.zh-CN.md) · [English](setup.md)

先按首页示例安装依赖并创建 Viewer。使用 Vite 时，可以参考[演示项目的配置](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/vite.config.ts)加载静态资源。包声明的 Node.js 最低版本为 22.13.0。

使用 Vite 和 TypeScript 时，在项目的类型配置中包含 `vite/client`，以便识别 CSS 导入。

## 资源检查

1. 确保应用与本库解析到同一份 Cesium。仓库使用 Cesium 1.148.1 开发，依赖范围为 `^1.146.0`。
2. 部署 Cesium 的 `Workers`、`Assets`、`Widgets` 和 `ThirdParty` 目录。自行托管时，在导入 Cesium 前将 `CESIUM_BASE_URL` 指向这些目录的父路径。
3. 在浏览器网络面板检查样式、TileJSON、瓦片、雪碧图和字体请求。跨域服务器需要允许应用所在的域访问。

需要压缩版本时，从 `cesium-vector-tileset/min` 导入。本库按主模块的相对位置加载 Worker 文件，复制发布文件时请把它们放在一起。

## 加载与取消

将下例放在已有 Viewer 的页面中。页面卸载时调用返回的清理函数。加载完成前取消会释放初始化中的地图，加载完成后用图元集合移除它。

```ts
import type { Viewer } from 'cesium';
import { CesiumVectorTileset } from 'cesium-vector-tileset';

function attachMap(viewer: Viewer, styleUrl: string) {
  const controller = new AbortController();
  let map: CesiumVectorTileset | undefined;
  CesiumVectorTileset.fromUrl(styleUrl, { signal: controller.signal })
    .then((loaded) => {
      if (controller.signal.aborted) {
        loaded.destroy();
        return;
      }
      map = loaded;
      map.errorEvent.addEventListener(error => console.error(error));
      viewer.scene.primitives.add(map);
    })
    .catch((error) => {
      if (!controller.signal.aborted)
        console.error(error);
    });
  return () => {
    controller.abort();
    if (map)
      viewer.scene.primitives.remove(map);
  };
}
```

调用 `viewer.scene.primitives.remove(map)` 移除地图。默认情况下集合会销毁地图。若集合设置了 `destroyPrimitives: false`，还需调用 `map.destroy()`。

## 二维地图

Demo 使用 `new WebMercatorProjection()` 作为 Viewer 的 `mapProjection`。调用 `viewer.scene.morphTo2D(0)` 切换到二维，`morphToColumbusView(0)` 切换至哥伦布视图。切换视图不会改变样式选择的瓦片格网。

[![伦敦二维地图](https://raw.githubusercontent.com/vesiumjs/cesium-vector-tileset/main/docs/images/demo-london-2d.jpg)](https://vesiumjs.github.io/cesium-vector-tileset/?preset=london&source=positron&mode=2d)

[样式与数据源](../guide/styles.zh-CN.md) · [瓦片格网与投影](../guide/projections.zh-CN.md) · [API 参考](../reference/api.zh-CN.md)
