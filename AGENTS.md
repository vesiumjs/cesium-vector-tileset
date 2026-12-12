# 项目约定

本项目将 MapLibre GL JS 的样式、瓦片与符号处理用于 Cesium，使用原版 Buffer\*Collection、Primitive 和 Worker。修改应以既有行为、真实输入及上游契约为依据。

## 关键命令

```bash
pnpm dev                    # Vite 开发服务器（demo）
pnpm lint                   # lint:eslint → lint:tsc → lint:oracle-tests
pnpm lint:eslint            # eslint . --fix，同时格式化 Markdown
pnpm lint:tsc               # vue-tsc --build --force，包含单测与 e2e 的 tsconfig
pnpm lint:oracle-tests      # 类型检查引用 maplibre-gl 源码的上游对照测试
pnpm test                   # vitest run（jsdom，配置见 vitest.config.ts）
pnpm test:e2e               # build:ci → build → playwright test
pnpm test:e2e:install       # 安装 Playwright 的 Chromium
pnpm build                  # 构建 demo
pnpm build:ci               # tsdown 构建库、Worker、类型声明及第三方声明
pnpm codegen                # 生成样式属性与 struct array
pnpm generate-unicode-data  # 生成 Unicode 属性表
```

e2e 默认使用 SwiftShader 软件渲染；设置 `E2E_GPU=hardware` 后，另外以硬件 GPU 运行标记为 `@hardware` 的画面对比用例（见 `playwright.config.ts`）。

修改后先运行 `lint:eslint` → `lint:tsc`，再按实际风险运行相关测试；脚本细节以 `package.json` 为准。

生成物 `packages/cesium-vector-tileset/src/**/*.g.ts` 由 `packages/cesium-vector-tileset/build/` 下的生成器维护，勿手改。修改生成器后重跑对应生成脚本，再跑一次 `pnpm lint:eslint`，生成物才会与提交态一致。

TypeScript 保持 `6.0.x`：`vue-tsc` 依赖 `typescript/lib/tsc`，`@typescript-eslint`（经 `@antfu/eslint-config` 引入）的 peer 上限为 `<6.1.0`。升级前核对两者都已支持。

## 工作方式

1. 先定位用户问题及负责它的模块，沿调用链核对公开入口、Worker 消息、资源所有权和已有约束。涉及术语时读取 `CONTEXT.md`；涉及与 MapLibre 的渲染差异、保留设计或待优化项时读取 `docs/known-differences.md`，更早的记录用 `git log -- docs/` 查。对照上游实现时按 `docs/upstream-file-map.md` 查找改名或移动的文件。
2. 说明改变哪个行为或消除哪项实际复杂度，然后在负责该行为的模块内完成修改。已有设计在契约成立时继续沿用；推翻设计须指出新的证据或已经改变的需求。
3. 根据改动风险选择验证方式。完成后说明结果、验证范围及仍然存在的限制；源码修改同步核对受影响的公开导出、调用方和文档。

局部修复默认保持其他模块的接口与职责；跨模块重构必须能解释为何局部改动无法解决问题。避免把任务扩展为全仓命名、风格或个人偏好的改写。

## 模块与 TypeScript

- 一个模块集中管理实际算法、状态或资源生命周期，向调用方提供小而清楚的接口。共享规则集中在负责它的模块中；只有一个实现、没有实际变化需求的适配层直接内联。
- 单次使用且仅转调函数、构造器或读取属性的包装直接内联。拆分文件以独立职责和实际复用为依据，不以行数或测试便利为依据。
- 使用现代 TypeScript 表达真实契约：类型推导、判别联合、`satisfies` 和明确的资源状态。减少 `any`、重复类型声明、强制断言及需要调用方维护的状态组合；类型技巧本身不是重构理由。
- 外部输入、取消、异步竞争、失效资源和 Worker 消息边界保留必要检查。内部已成立的类型和生命周期约束直接使用；缺少必要数据时明确失败，避免默认零值、静默跳过和猜测式回退掩盖错误。
- 文件名使用 `kebab-case`，命名表达职责，使用 `value` 等完整常用词。注释解释单位、坐标系、所有权、上游差异及选择原因，不复述代码。
- 依赖保持原版：不修改 `node_modules`、不创建 `patches`、不添加运行时猴子补丁或复制依赖接口的本地兼容层。上游限制说明事实及影响，在本项目既有职责内处理。
  - Cesium 未写入类型声明的运行时导出（`Texture`、`DrawCommand`、`PrimitivePipeline` 等）只在 `packages/cesium-vector-tileset/src/cesium-internals.ts` 声明和读取，模块加载时逐项检查。升级 Cesium 时先核对这个文件。
  - 唯一例外：`render/scene/draped-surface-pass.ts` 的 `SceneHub` 在单个 scene 实例上替换 `VectorProvider.markForFrame` 与 `Globe.render`，因为 Cesium 没有让外部 primitive 参与贴地表面渲染的公开入口。它不改原型，最后一个使用者释放时恢复原方法。升级 Cesium 时须核对这两个方法的签名与调用时机；不得新增同类改写。

## 验证与测试取舍

**测试不是每次修改的必要项，也不以测试数量或覆盖率作为质量目标。** 选择能证实用户要求的最小验证：静态检查、已有用例、实际运行或临时探针均可。

- 默认不新增测试。新增永久测试前，说明它将防止哪种真实且可能再次发生的错误，以及已有验证为何无法发现它；优先扩展或合并已有代表用例。
- 永久测试只保留有长期价值的算法边界、异步竞争、资源生命周期、关键用户行为和渲染回归。断言可观察结果，避免私有字段布局、常量快照、包装转调、照抄实现和等价参数穷举。
- 为定位一次问题编写的小测试、诊断脚本和实验探针，在验证完成后从正式测试集合移除；需要保留复现材料时归档到缓存目录，不让它成为日常验证负担。
- 修改涉及的测试中，删除已被更高层代表验证覆盖的重复测试、失效接口测试和无长期价值的探针。模块接口收敛后替换旧测试，避免新旧两套叠加。
- 命名、注释、文档、配置常量、简单转调及低风险整理通常只需静态检查。日常验证限受影响范围；全套测试仅在具体跨模块风险或用户明确要求时运行。
- 性能与画面验证使用代表性实际场景，先校准输入、相机和渲染分支，记录必要原始证据。局部采样不能代替完整场景性能，扩大参数矩阵不能代替定位根因。
- 发布流程只构建、打包和发布，不运行测试。永久单测放在实现同级 `__test__/`，浏览器端到端用例放在 `e2e/`；临时脚本放 `node_modules/.cache/temp/`，运行产物放 `node_modules/.cache/playwright/`。

## README 与 Demo

`README.md`（英文）与 `README.zh-CN.md`（中文）面向使用者，两者内容保持一致：安装、接入、常用操作、示例场景链接与截图、支持范围。审计、内部算法和性能诊断写在 `docs/`。发布流程会把 README 复制进 npm 包，因此链接一律写完整 GitHub 地址：文件用 `blob/main`，目录用 `tree/main`，图片用 `raw.githubusercontent.com`（`blob` 地址不返回图片字节），不用相对路径。

Demo（`src/`）的约定见 `src/AGENTS.md`。
