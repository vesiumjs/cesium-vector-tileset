# CesiumVectorTileset API 参考

[返回首页](../../README.zh-CN.md) · [English](api.md)

从 1.x 升级时，请注意 2.0.0 调整了拾取结果的字段。迁移方法见[更新日志](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/CHANGELOG.md)。

`CesiumVectorTileset` 继承 Cesium 的 `PrimitiveCollection`。将它添加到 `viewer.scene.primitives`，由 Cesium 调用逐帧更新方法。

## 创建与配置

`await CesiumVectorTileset.fromUrl(url, options)` 接收样式地址。使用样式对象时，调用 `new CesiumVectorTileset({ style, ...options })`，再等待 `map.whenReady()`。

| 选项 | 默认值 | 用途 |
| --- | --- | --- |
| `style` | 构造函数必填 | `TilesetStyleSpecification` 样式对象 |
| `signal` | 无 | 仅 `fromUrl` 支持。初始化期间可通过 `AbortController` 取消 |
| `show` | `true` | 初始可见性 |
| `allowPicking` | `false` | 布尔值或按图层类型设置的开关，未列出的类型关闭 |
| `heightReference` | `HeightReference.NONE` | 三维几何贴地方式，符号独立采样 |
| `gpuMemoryBudgetBytes` | 268435456 | 瓦片显存预算，活跃瓦片可能超出预算 |
| `zoomLevelsToOverscale` | 4 | 超过矢量源最高级别后继续从最深层瓦片重新解析的级数 |
| `localIdeographFontFamily` | `'sans-serif'` | 本地绘制中日韩表意文字的字体。设为 `false` 时向字形服务请求 |
| `transformRequest` | 无 | 改写资源地址或请求头，可返回请求参数、对应的 Promise 或 `undefined` |
| `showCreditsOnScreen` | `true` | 在画面上显示署名，设为 `false` 时移入 Cesium 署名弹窗 |

## 就绪与错误

`ready` 和 `whenReady()` 跟踪首次样式初始化。`tilesLoaded` 还会检查当前视野的数据源、上传、绘制属性更新和符号排布。移动相机后它可能重新变成 `false`。

初始化失败会拒绝 Promise。地图创建后，`errorEvent` 报告样式验证、资源和 Worker 错误。`setStyle` 切换格网、`updateImage` 尺寸不符以及在样式就绪前调用要素状态方法会直接抛出异常。

```ts
const unsubscribe = map.errorEvent.addEventListener(error => console.error(error));
// 停止监听时调用
unsubscribe();
```

## 常用成员

- `show` 与 `showCreditsOnScreen` 可读写。`styleSpec` 返回当前样式，通过 `setStyle(style)` 提交更改。
- `addImage(id, image, options?)`、`updateImage(id, image, options?)` 和 `removeImage(id)` 管理具名图像。更新时保持原尺寸。
- `setFeatureState(target, state)` 合并状态，`getFeatureState(target)` 读取状态，`removeFeatureState(target, key?)` 删除单个键或全部状态。省略目标 ID 会扩大删除范围。
- `setGpuMemoryBudgetBytes(bytes)` 修改瓦片缓存预算。`stats()` 返回当前统计快照。
- 静态方法 `addProjection(crs)` 与 `removeProjection(name)` 管理自定义格网。

## 统计口径

`renderableTiles` 包含用于临时覆盖的父子瓦片。`pendingPublishes` 表示等待发布的瓦片。`gpuMemory` 统计瓦片预算内的资源，`renderPassGpuBytes` 单独统计地形纹理和透明挤出的离屏目标。`submittedCommands` 是 Cesium 剔除前的命令数，不能据此推算要素数量或帧率。

[接入与部署](../guide/setup.zh-CN.md) · [样式与数据源](../guide/styles.zh-CN.md) · [拾取与高亮](../guide/interaction.zh-CN.md) · [地形与遮挡](../guide/terrain.zh-CN.md) · [瓦片格网与投影](../guide/projections.zh-CN.md)
