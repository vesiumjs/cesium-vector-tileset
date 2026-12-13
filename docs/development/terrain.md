# 贴地渲染的设计与边界

Cesium 负责地形加载、细化和场景深度。矢量图层复用当前场景已绘制的地形网格。几何贴合、符号排布和可见性判断在不同阶段进行，必须分别处理。

## 各图层如何使用地形

| 消费方 | 高度或表面来源 | 更新条件 |
| --- | --- | --- |
| 普通面 | 按矢量源瓦片建立边索引，通过场景深度还原表面位置，必要时重放表面网格 | 地形细化时沿用已有矢量边索引 |
| 线、轮廓、圆点、图案、栅格、挤出 | 顶点按经纬度查询共享高程图集，挤出保留以米为单位的高度 | 可见地形网格改变时更新对应页和目录 |
| 文字、图标 | 按锚点或沿线字形位置查询地形高度，结合样式偏移参与排布 | 地形细化或垂直夸张变化后重新采样，更新高度缓冲 |
| 样式缩放与透视 | 优先使用中心视线命中的已加载地形，未命中时使用椭球估算 | 相机、地形或夸张参数变化时重新求值 |

只有普通面支持贴合 3D Tiles。符号可以被模型遮挡，但模型屋顶不会成为符号锚点的高度来源。顶点采样的精度受网格分辨率和几何边长限制。各模式的具体差异见[已知差异](../known-differences.md)。

## 样式顺序与 Cesium 的集成

Cesium 的 [VectorProvider](https://github.com/CesiumGS/cesium/blob/1.148.1/packages/engine/Source/Core/VectorProvider.js#L74-L86) 支持折线和多边形。[地球着色器](https://github.com/CesiumGS/cesium/blob/1.148.1/packages/engine/Source/Shaders/GlobeFS.glsl#L581-L582) 先画面再画线，[折线着色器](https://github.com/CesiumGS/cesium/blob/1.148.1/packages/engine/Source/Shaders/VectorCommon.glsl#L112-L160) 处理重叠线段的方式也与逐层透明合成有差异。直接合并全部面和线会改变道路外框、内芯、透明覆盖和交错图层的顺序。

项目在 `render/scene/draped-surface-pass.ts` 集中管理场景接入。一个场景内的使用者共享 `SceneHub`，最后一个使用者释放时恢复原方法。启用地形深度测试且地球不透明时，三维场景的首层背景可在地形分类阶段按遮罩绘制，不写入深度。后续背景仍需遵循样式顺序。

## 升级 Cesium 时的检查项

- 核对 `VectorProvider.markForFrame` 与 `Globe.render` 的签名、调用顺序和资源释放时机。检查多个地图共用场景和依次移除的行为。
- 对照 [GlobeSurfaceShaderSet](https://github.com/CesiumGS/cesium/blob/1.148.1/packages/engine/Source/Scene/GlobeSurfaceShaderSet.js#L143-L147) 的着色器条件，分别验证普通绘制、拾取、深度纹理不可用以及混合 3D Tiles 的路径。
- 使用带多影像层、透明面和道路外框的完整样式，对照颜色与拾取结果。相关上游变更见[拾取修复](https://github.com/CesiumGS/cesium/pull/13917)和[多影像层修复](https://github.com/CesiumGS/cesium/pull/13922)。
