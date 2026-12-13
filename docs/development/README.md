# 开发与调试

[中文接入指南](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/guide/setup.zh-CN.md) · [English setup guide](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/guide/setup.md)

在仓库根目录运行 `pnpm install` 和 `pnpm dev` 启动 Demo。开发约定见 [AGENTS.md](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/AGENTS.md)。遇到术语或上游文件名差异时，查阅[术语表](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/CONTEXT.md)和[上游文件对照](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/upstream-file-map.md)。

## 一张地图如何进入场景

以下路径以 [packages/cesium-vector-tileset/src](https://github.com/vesiumjs/cesium-vector-tileset/tree/main/packages/cesium-vector-tileset/src) 为起点。

1. **初始化**。公开入口 `cesium-vector-tileset.ts` 接收样式对象，或通过 `fromUrl` 请求样式。初始化期间工厂负责释放取消或失败的实例。工厂成功返回后，调用方负责将实例加入场景或销毁它。
2. **选取瓦片**。`render/scene/tileset-renderer.ts` 协调每帧更新。相机和格网决定瓦片范围，数据源按自身级别约束请求瓦片。等待目标瓦片时，已加载的父子瓦片可暂时补位。
3. **解析与发布**。瓦片 Worker 处理数据和样式布局。几何准备与提交分阶段进行，主线程负责创建和释放场景资源。样式就绪、瓦片解析结束和可见结果发布是不同时间点。
4. **绘制**。面、线、圆点、标注、挤出和栅格按图层需求生成绘制命令。三维地形下，普通面贴合表面，其余几何和符号按各自的采样规则更新。拾取还需要保留图层与要素之间的对应关系。
5. **退役与销毁**。离开视野的资源可以短期保留以支持回退和淡出。缓存预算优先淘汰可释放的瓦片。移除实例时要同时检查挂起任务、事件监听、共享资源引用和场景接入点。

## 排查入口

| 问题 | 参考文档 |
| --- | --- |
| 与 MapLibre 的渲染结果不同 | [已知差异和设计取舍](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/known-differences.md) |
| 首屏慢、平移卡顿或缓存持续增长 | [渲染成本与资源管理](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/development/performance.md) |
| 需要调整贴地路径或升级 Cesium | [贴地设计与边界](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/development/terrain.md) |
| 山体漏色、几何穿插或标注偏移 | [地形排查](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/development/troubleshooting.md) |
| 需要复现低角度或分段剔除对照 | [验证记录](https://github.com/vesiumjs/cesium-vector-tileset/blob/main/docs/development/validation.md) |

## 验证变更

先运行 `pnpm lint:eslint` 与 `pnpm lint:tsc`。按改动范围选择相关 Vitest 或 Playwright 用例。检查发布构建时，先执行 `pnpm build:ci` 和 `pnpm build`，再运行 `pnpm exec playwright test e2e/demo-production.spec.ts`。

报告画面问题时附上样式、Cesium 版本、视图模式、地形开关、画布大小与像素比。Demo 的「复制预设链接」保存预设和已应用的选项。若手动移动过相机，另附「相机与性能」中的经纬度、高度、方位角、俯仰角和横滚角。
