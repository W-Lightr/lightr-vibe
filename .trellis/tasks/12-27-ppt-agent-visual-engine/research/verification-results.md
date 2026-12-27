# 实施与验收验证记录（R1–R5）

日期：2026-12-27。分支 `feature/ppt-agent-visual-engine`，HEAD `4377c05`（代码基线 `b999c04`）。本记录完成后所有改动均**未提交、未归档、未切换分支**；任务目录保留在 `.trellis/tasks/12-27-ppt-agent-visual-engine/`。

## 0. 基线复现（改动前）

在 HEAD 基线代码上确认了用户反馈的两处根因：

1. `useSlideCreation.ts`（基线约 310 行）在 `state.stage === 'done'` 时，对“继续生成 3 页”调用 `submit` 返回 `false`，`OfficeAiPanel.submitPrompt` 落入普通 ACP 编辑。
2. ACP/MCP 调用 `add_slide`（`office.rs`）只创建 `elements: []` 的空白页，随后模型用 `add_text` 以默认样式叠加文字，导致“续写变成普通 ACP 编辑 / 白板页”，丢失已确认主题与版式体系。
3. `slideDesign.ts` 使用本地 `buildDeckFromSpec` 生成版式，而非 ppt-master 的真实 SVG 模板与风格规范；`slideVisualPlan.ts` 仅按页类型/字数/奇偶筛选配图，默认配置下退化为“只有封面有图”（`tests/slideVisualPlan.test.mjs` 中的 `reproduces baseline only-cover defect...` 用例固化了这一对照）。
4. `exportPptx` 使用 `LAYOUT_16x9`（高 405pt）而内部逻辑画布按 540pt 计算，导出重开后字号被放大 4/3。

基线上原有测试（Rust `slide` 测试、原 4 个幻灯片浏览器脚本）通过，说明上述问题属于旧行为本身而非偶发失败。

## 1. 资源打包与许可合规（R2）

- 上游参考只读目录 `D:/Code/Rust/ppt-master`：版本 `v8.0.2`（tag），commit `55c6df11c0f2655093904960d2f6692027ae124f`，MIT License，`Copyright (c) 2025-2026 Hugo He`。
- `src/assets/ppt-master/` 内保存 **44 个逐字节未改**的上游文件（10 个 `editorial_bleed` SVG、20 个 `presentation_core` SVG、2 个布局 `design_spec.md`、6 个风格 `design_spec.md`、5 篇指南文档、`LICENSE`）+ `manifest.json`（含每项 sha256、字节数、`sourcePath`、`layoutKey`/`styleId`、上游版本/commit/许可证元数据）+ `VENDOR.md`（来源、本地策略适配说明与上游 `visual-review-trigger: explicit-user-only` 的本地遵守方式）。
- `.gitattributes` 为 `src/assets/ppt-master/** -text`，保留上游原始 CRLF 字节；已核对 `LICENSE` sha256 `cd9cf27f...` 与 `01_hero_full.svg` sha256 `44e396fc...` 与上游逐字节一致。
- `scripts/sync-ppt-master.mjs` 支持 `--from` 只读导入、`--check` 离线哈希与内嵌包一致性校验、`--update-hashes`，并支持 env `PPT_MASTER_VENDOR_DIR` / `PPT_MASTER_BUNDLE_FILE` 重定向（测试在临时副本中篡改文件会被 `--check` 拒绝）。
- `src/views/office/components/pptMasterBundle.ts` 内嵌全部文件文本与完整 LICENSE，浏览器运行时与测试均不读磁盘、不引用开发机 `D:/Code/Rust/ppt-master` 路径。
- 预览卡片（`data-layout-ref` / `data-template-sha256`）、样页下方溯源文案（`sourcePath · sha256:... · ppt-master 版本 (commit)`）与导出 PPTX 演讲者备注（含 `ppt-master`、commit sha 与来源路径）三处均可溯源。

## 2. R1–R5 实现要点与验收证据

### R1 统一创作路径

- `slideIntent.ts` 统一路由 `create/continue/insert/redesign/review/image/direct`；`OfficeAiPanel.submitPrompt` 先走 `submitCreation`，纯单图操作交给原确认卡片，精确文字修改（`把X改为Y`、`标题改为`、`精简当前页` 等）返回 `false` 走普通 ACP。
- 续写/插页调用 `planAdditionalPages`（`selectAdditionalRawPages` 过滤 `{reuse}` 与已有页标题重复项），大纲卡片只展示新增页；确认后复用已确认 `DeckDesignState` 的 `theme`/`styleId`/素材偏好直接进入样页预览（可点“更换模板”回 `template`）。
- 局部重设计 `planRedesignPages` 保持目标页稳定页 ID（`targetPageIds`/`plannedPageIds`），保留原有演讲者备注与额外手工文本行，避让原 `layoutRef` 选择新构图；其余页完全不写。
- Rust `SlideDeckState.revision` 单调递增，`slide_deck_apply_pages` 在单锁内完成幂等查询（先于版本校验）→ `expectedRevision` → `expectedSlideIds` / `expectedPage` → 三态邻点（省略/`null`/字符串）校验 → 写入与撤销栈记录。`slide_deck_undo` peek 校验通过后才 pop，仅回退未改动的目标页。
- MCP 非空白 `add_slide` 经 `handle_slide_apply`/`queue_slide_design_requests` 入队去重、发 `office://slide-design-request` 并立即返回 `delegated:true, status:'awaiting_outline_confirmation'`（不建空白页、不重复 add_slide+add_text）；前端 `handleDesignRequest` 先记 `handledRequestIds` 并 ack 再展示新增大纲。显式 `blank:true` 直接原子插入。`slide_apply_pages` 已同步到 MCP sidecar、companion bridge、`builtin_tools` 与前端桥接。

### R2 真实模板与可替换渲染

- `pptMaster.ts` 从 30 个真实 SVG 模板 AST 组合受限 SVG（换肤、槽位映射、蒙版归一化为 `#0B1120` 半透明纯色且透明度上限 0.78），`slideSvg.ts` 转换为原生 `SlidePage`（文本、形状、图片、`SlideChartElement`/`SlideTableElement`/`SlideSmartArtElement`）。
- 模板 `compileTemplatePageSync` 与异步 `compileTemplatePage` 逻辑一致；模板缓存以 SVG 原文为键，替换 `PPT_MASTER_FILES` 内容立即改变编译结果。

### R3 逐页视觉规划

- `slideVisualPlan.ts` `planSlideVisuals` 输出逐页意图、焦点、`layoutRef`/`layoutFamily`/`treatment`、图片用途/比例/裁切/文字安全区/蒙版透明度、原生图表/表格/SmartArt 标记、保留对象与理由。
- 对比/图表/表格页（`isDataEvidence`）不强行配图；相邻页与已用构图去重；仅当用户明确说“只要封面有图”等措辞才设 `onlyCoverImages`；无显式约束且开启配图源时不会退化成“只有封面有图”。
- 联网/图库/生图默认关闭；生图仍需图片工作室渠道与 `agentToolsEnabled` 及显式指令。

### R4 受限 SVG 创作、局部降级与原生导出

- `composeAgentPageSvg` 直接调用 `lightrAgentService.complete` 获取原始文本并提取 `<svg>`（不经 JSON 解析器），带 `AbortSignal`、默认 45s 超时（可配 `timeoutMs`）与 `isStale` 过期丢弃。
- `slideSvg.ts` 为纯 TS 受限解析器：拒绝 `<script>`、事件属性、`foreignObject`、`<a>`、外链图片、`use`、`style`/`class`/`mask`、动画、`DOCTYPE`/`ENTITY`/命名实体、外部 `url(http...)` paint（`fill`/`stroke` 非 `#id` 引用的 `url(...)` 在解析期直接拒绝）、非法颜色、`path.d` 未知指令字符、非成对/非法 `points` 与非有限/越界坐标。图片 `href` 仅接受内部 `asset:<key>`/`#<key>` 绑定。
- 复杂 `<path>` 先转原生近似形状并记 `design.fallbacks`；若提供局部栅格化器则替换为同 ID 有界光栅 `SlideImageElement`（`kind: 'raster'`），文本框保持原生。`revertSlideFallback` 只移除该记录 `replaceAssetIds` 的替代对象并保留其余原生对象。Agent SVG 整体被拒绝/超时/过期时回退到同模板原生构图并在 `notes` 与卡片消息中给出可见降级说明。
- PPTX 导出改用 `LAYOUT_WIDE`（960×540pt，EMU `12192000×6858000`），坐标 `px/72` 英寸、字号按 pt 原样写出，修复了旧版导出重开字号放大 4/3 的问题；原生导出 `addChart`（含真实分类和数值）、`addTable`（表头用 `headerTextColor`）、文本、形状、图片（含 `fit`）和带 `a:ea` 的中文字体。`SlideImageElement` 新增 `fit?: 'cover'|'contain'` 并在 Konva、`SlidePreview`、PPTX 中一致支持。

### R5 视觉审查

- `slideReview.ts` `reviewDeckVisuals` 检测文字遮挡数据/对象、低对比（尊重前景图片与蒙版）、连续重复构图、越界/溢出并报告 1-based 页码；局部修复只提交目标页（`commitRepaired` 校验目标页仍是原快照，冲突页跳过）。
- 浏览器有 DOM 时 `captureDeckScreenshots` 用 Canvas 生成 `captured: true` 的缩略图列表与 JPEG 拼版（`contactSheet`），问题页可附完整 PNG。`runVisualReview` 仅在 `visionReview` 开启且模型 `supportsVision === true` 时发送截图（带 `allowImages: true`）。
- Rust `lightr_agent_complete` 对非空 `images` 强制二次门控（`allow_images == Some(true)` 且活动模型 `supports_vision == Some(true)`），最多 8 张、仅 PNG/JPEG base64 并核对解码后魔数与大小；OpenAI 走 `image_url`，Anthropic 走 base64 `image` block；无图时请求体 content 保持字符串不变。

## 3. 验证过程中发现并修复的缺陷

以下问题均由新增/既有测试在验证阶段发现并已修复（非仅测试脚本问题）：

1. **`composeAgentPageSvg` 用错了内部 `complete()` 包装器**：原实现调用 `slidePlanner` 内部把 context 二次 `JSON.stringify` 并对结果跑 `extractJsonObject` 的 `complete()`，导致合法 SVG 字符串永远解析失败而 100% 回退。改为直接调用 `lightrAgentService.complete` 并提取 `<svg>` 原文。
2. **重试按钮在生成报错后完全失效**：`generate` 抛错进入 `stage='paused'` 且 `error` 非空时，卡片只显示“重试”（“继续生成”按钮因 `!error` 隐藏），但 `action('retry')` 把名字映射回 `'generate'` 后被 `generate` 的阶段门禁（只允许 `preview`/`done`）直接 return。现修复为：`paused` 状态下 `generate`/`resume` 的 `retry` 映射到 `resume`（从断点 `progress` 恢复，配合 `operationId` 幂等与缓存 `pageAt` 不产生重复页）；另新增 `failedStart`，规划新增/重设计大纲失败时点击“重试”重跑该次 `startOperation` 而非过期的 `lastAction`。
3. **`structuredClone` 克隆 Vue 响应式 Proxy 抛 `DataCloneError`**：`startOperation` 与 `generate` 基线刷新处对来自 `currentSlides()`（`SlideEditor.slides.value` 响应式代理）的页对象直接 `structuredClone`，导致“重设第 1 页”必现失败。已改为 `JSON.parse(JSON.stringify(...))`。
4. **显式空白页位置被忽略**：`routeSlideIntent` 对“在第 2 页后插入一页空白页”只返回 `explicitBlank:true` 而丢弃页码；`startOperation` 空白分支又在 `afterPageId` 为 `undefined` 时回退到当前激活页。现解析 `afterPageNumber`/`beforePageNumber` 并传入 `describeInsertTarget`，未指定位置时默认追加到文末（与普通插页/续写一致），锚点不存在时报错保护。
5. **Agent SVG 被安全拒绝返回 `null` 时缺少可见降级说明**：原 `buildAgentRefinedPage` 只在 `svgOverride` 非空但编译失败时写降级备注，`composeAgentPageSvg` 安全拒绝返回 `null` 时静默走模板。现已补上 `wantsAgentSvg && !svgOverride` 分支，在 `page.notes` 与卡片摘要中明确写出降级原因。
6. **默认 `medium` 密度下结尾页也配全幅照片导致无法插入新图，且 `imagePlacement` 把全幅背景图当障碍**：调整 `medium` 下 `closing`/`section` 默认克制排版（`high` 才配全幅），并让 `SlideEditor.imagePlacement` 允许新插图叠放在全幅背景照片之上（`layerOrder` 保证在背景图之上、正文之下），仍避开前景图与文本/数据对象。
7. **SVG 解析期校验不够 fail-closed**：外部 `url(http...)` paint 与畸形 `path.d`/`points` 原先等到转换阶段才处理。现已前移到 `validateAttributes` 解析期拒绝。
8. **`parseVisualConstraints` 漏识别“只要封面有图”**：正则补充 `只/仅` 后允许 `要/有` 及 `封面有图` 表述。

## 4. 测试执行结果（全部通过）

### Node 单元测试（Node v24 原生 type-stripping）

命令：
```
node --test tests/slideSvg.test.mjs tests/pptMasterAssets.test.mjs tests/slideVisualPlan.test.mjs tests/slideReview.test.mjs tests/slideQc.test.mjs tests/slideIntent.test.mjs
```
结果：初次全量验收 **24/24 通过**；补充截图授权隐私路由用例后复跑 `slideIntent.test.mjs`（5 项）、`slideVisualPlan.test.mjs`、`slideReview.test.mjs`、`slideQc.test.mjs`、`slideSvg.test.mjs`、`pptMasterAssets.test.mjs` 合计 **25/25 通过**（含 44 资源逐字节哈希/LICENSE、`sync-ppt-master --check` 篡改检测、无开发机路径依赖、30 模板原生编译与溯源、资源替换渲染变化、缺图重排无占位图/无 `{{}}` 残留、SVG 安全拒绝与 tspan/锚点/原型链安全、复杂 path 近似与栅格化回退、R3 基线仅封面缺陷复现与新版分布/显式仅封面/数据页对比度、R5 规则遮挡/对比/重复页码与冲突安全修复、意图路由与显式空白定位，以及视觉外发的否定/疑问/引用/普通本地审查 vs 明确肯定指令路由回归）。

### 浏览器 E2E（在干净无 HMR 污染的新端口 Vite 1442 上串行执行）

为避免修改源码后 Vite HMR 给模块加 `?t=` 导致测试内 `import('/src/services/lightrAgentService.ts')` 与组件内引用分裂成两个实例（`lightrAgentService.complete` monkey-patch 失效），所有浏览器脚本均在启动后未再改源码的干净 Vite（1442）上**串行**运行：

| 脚本 | 结果 | 覆盖要点 |
| --- | --- | --- |
| `tests/slideUnifiedAgentBrowser.mjs`（新增） | 通过（Part 1–4 全绿） | 见下方明细 |
| `tests/slideCreationBrowser.mjs`（更新 IPC mock 为有状态快照/revision/幂等/撤销模拟器） | 通过 | 问答、reuse 大纲、模板选择、联网开关、样页、失败暂停、卸载重开恢复、resume、单图增删改确认卡、功能区配图与插图、PPTX 导出；`精简当前页` 返回 `false` |
| `tests/slideIllustrationBrowser.mjs` | 通过 | 本地 SVG 插画场景安全与画框几何 |
| `tests/officeSlideBrowser.mjs` | 通过 | 既有 PPTX 导入回归 |
| `tests/slideMediaBrowser.mjs` | 通过 | 素材来源权限、图库/联网/生图门控 |
| `tests/officeRecoveryBrowser.mjs` | 通过 | doc/sheet/slide ACP 会话与恢复回归（含普通 ACP 路径） |

`slideUnifiedAgentBrowser.mjs` 明细（模型补全、ACP prompt、外部图库与生图 IPC 全部本地 mock 并计数，无任何真实付费/外网请求）：

- **Part 1（R4 Agent SVG + R5 截图与视觉门控）**：合法 SVG 通过；含 `<script>`/`onclick`/外链图 SVG 拒绝；`timeoutMs:60` 对 400ms 慢响应在约 73ms 内丢弃返回 `null`；`isStale:()=>true` 丢弃过期响应。Canvas 真实生成 3 张缩略图与 JPEG 拼版及 1 张全页 PNG；注入第 1 页低对比与文字重叠后，`visionReview:true` + `supportsVision:true` 时视觉模型收到拼版与截图（`allowImages:true`）且仅修复目标页（第 2、3 页 JSON 与引用完全不变）；`supportsVision:false` 即使勾选也 0 次模型图片调用且不声称截图审查；`visionReview:false` 0 次图片外发且摘要明确“未进行视觉模型截图审查”；复杂 `<path>` 局部栅格化为图片而标题文字仍为原生文本框。
- **Part 2（R3 同一大纲两版 + R2 溯源）**：同一 5 页大纲，勾选“联网配图”的丰富版真实调用 mock `image_search`/`image_fetch`，包含非封面全幅或图文版式页，对比页无装饰图片，图表/表格无文字遮挡；模板卡片 `data-layout-ref`/`data-template-sha256` 全部能在 manifest 找到对应 sha256，样页溯源文案含 `ppt-master` 与 `sha256:`。不联网且关闭 SVG 插画的另一版，`image_search`/`image_fetch`/`image_generate` 增量为 **0**，所有页 0 位图且每页都有设计过的原生内容（非空白）。
- **Part 3（R1 全链路）**：
  - 新建 3 页（选模板 `.nth(2)`，设计状态持久化 `style.theme`/`provenance`，规则审查标签 `data-vision-used="0"`）→ 用户在第 1 页真实 `textarea` 写手工备注并同步到服务端。
  - 输入“继续生成 3 页”：不进 ACP（`acpPrompts` 计数不变），大纲卡片只显示 3 页（模型混入的 `{reuse:1}` 被过滤）；确认后复用主题直达 `preview`。
  - 第 2 张续写页模拟“服务端已写入但回执丢失”：客户端进入 `paused`，服务端已有 5 页而本地草稿 4 页；点击“重试”后恢复为 `done`，最终恰好 6 页、ID 全唯一、前 3 页 ID 顺序完全不变、第 1 页手工备注保留、新增 3 页标题顺序正确且背景/对比度审查无问题、图表页有原生内容。
  - 卸载并重新挂载（模拟关闭重开）：草稿恢复 6 页且手工备注仍在；输入“在第 2 页后插入一页供应链韧性的页面”→ 确认后插入到索引 2，其余 6 页 ID 顺序完全不变，新页继承 `styleId` 与主题设计状态。
  - 先把激活页切到最后一页再输入“在第 2 页后插入一页空白页”：空白页精确落在索引 2（`elements: []`），其他页完全不变；点面板“撤销 AI 修改”后恰好移除该空白页，7 页快照逐字节恢复到插入前。
  - 连续派发两次相同 `requestId` 的 `lightr:slide-design-request`（MCP 委派）：未确认前 0 页新增、大纲只规划 1 页、服务端 ack 收到请求；确认生成后恰好新增 1 页并回调 `slide_design_complete`（`mcpop001`）。
  - “重设第 1 页”且模型输出恶意 SVG：目标页 `id` 不变、`layoutRef` 变为新构图、非 `agent-svg`、`window.__xssExecuted` 未执行、`notes` 含降级说明与手工备注、第 2–8 页 JSON 完全不变。
  - “重设第 2 页”且模型输出复杂曲线 SVG：第 2 页 `svgSource='agent-svg'` 且含 `raster` 降级记录、标题为原生文本；卡片 `[data-fallback-list]` 显示该记录与“第 2 页”页码；点击“回退”后仅该降级记录与替代对象被移除，其他页字节级不变。
  - 重设第 3 页时在提交瞬间注入用户并发手工修改：进入 `paused`，服务端与本地均保留手工修改而非覆盖。
  - 输入“把第 2 页标题改为 季度运营回顾”：普通 ACP `prompt` 被调用（精确文字修改直达）。
- **Part 4（R4 导出与重开）**：导出 4 页 PPTX，验证 `<p:sldSz cx="12192000" cy="6858000">`、原生 `<p:sp>` 文本与形状、`<c:chart>` 引用及 `ppt/charts/chart1.xml`（含 `Q1`/`120`/`198`，不含模板示例序列名 `Actual`/`Adoption`）、`<a:tbl>` 表格、备注含 `ppt-master` 与 `55c6df11`；再用 `importSlides` 重开：标题/正文以独立文本框存在、正文字号与 `x` 坐标 1:1 往返（误差 < 1pt / < 2 逻辑单位）、表格单元格与行列原样回读。PowerPoint/WPS 重开时图表为原生可编辑 `<c:chart>` 部件而非位图截图。

### Rust 测试与编译检查（隔离 `CARGO_TARGET_DIR`）

环境约束：默认 `src-tauri/target` 下有正在运行的 `lightr-vibe.exe`（PID 19276）占用 sidecar `.exe`，`tauri-build` 会报 `PermissionDenied`（OS error 5）。遵守不杀用户/他人进程的要求，所有 `cargo` 命令设置 `$env:CARGO_TARGET_DIR = 'C:\Users\29028\AppData\Local\Temp\opencode\lightr-cargo-target'` 在隔离目录编译与测试：

- `cargo test --lib slide`：10 通过（5 原有 + 原子幂等/中插/替换、并发同版本只有一个成功、作用域撤销保护其他页手工修改与后追加页、MCP `add_slide` 委派与显式空白及去重、三态 `null`/整批原子性等）。
- `cargo test --lib vision_review`：2 通过（图片授权与 `supports_vision` 双重门控；PNG/JPEG 魔数校验与 OpenAI/Anthropic 内容块构建）。
- `cargo test --lib companion_bridge`：14 通过（含 `slide_apply_pages` 工具分类与 token 授权）。
- `cargo test --lib office::tests`：32 通过。
- `cargo check --bin lightr-office-mcp`：通过。
- 既有警告 `src/ooxml.rs:4227 duplicated attribute #[test]` 为基线既有警告，本次未修改 `ooxml.rs`。

### 前端类型检查与生产构建、资源校验

- `pnpm build`（`vue-tsc --noEmit` + Vite 生产构建）：通过（仅有仓库既有的 chunk 体积与 `"use client"` 指令提示）。
- `node scripts/sync-ppt-master.mjs --check`：通过（44 assets，commit `55c6df11`）。

## 4.5 截图外发授权隐私修复（后续小范围补丁）

在完整浏览器验收通过后，针对用户指出的截图外发误判与一次性按钮污染持久偏好问题做了小范围修复（仅改 `slideIntent.ts`、`useSlideCreation.ts`，补测试与文档，不回退其他成果）：

### 原问题

1. `slideIntent.ts` 旧正则 `/用视觉模型|让视觉模型|视觉模型审查/.test(text) && /审|检查|复核|看/.test(text)` 会把“不要用视觉模型审查”“能否用视觉模型检查？”“他说‘用视觉模型审查’”等否定、疑问、引用句误判为 `visionReview: true`。
2. `useSlideCreation.runReviewOnly` 旧逻辑 `visionOverride ?? Boolean(state.media.visionReview)`：当本地审查指令的 `decision.visionReview` 为 `undefined` 时会回退读取持久 `media.visionReview`，导致旧值为 `true` 时普通本地审查也外发截图。
3. `action('vision-review')`（卡片“视觉模型复核”一次性按钮）旧逻辑直接写 `state.media.visionReview = true`，随后 `runReviewOnly` 内的 `persist()` 把它持久化到 localStorage，导致一次按钮点击永久改写后续批次的自动外发偏好，且后续无重新勾选也会自动恢复。
4. 用户发送否定/限制外发文字时，旧持久 `media.visionReview: true` 没有被撤回；刷新/重开 `restore()` 也会原样恢复持久 `visionReview: true`。

### 修复内容

- **`slideIntent.ts`**：
  - 新增 `stripQuotedSpans`（剥离 `“…”`/`「…」`/`"…"` 引用块）与否定、疑问、引用判定：`isVisionDenyInstruction` 在句段内识别“不要/禁止/不允许/无需/关闭…视觉模型/截图”及“只做/仅做本地检查”等限定（不跨逗号扩散否定到后一肯定分句，且疑问句不判为否定）。
  - `isExplicitVisionAffirmative` 只接受分句句首的明确祈使/许可句式（如“（请）用视觉模型审查/复核/检查”“把截图发给视觉模型”“允许发送截图给视觉模型”“开启视觉模型复核”），且先排除否定、疑问与纯引用。
  - `routeSlideIntent` 审查分支显式返回布尔 `visionReview`：明确否定/仅本地检查返回 `{ kind: 'review', visionReview: false, revokeVisionConsent: true }`；疑问或引用返回 `{ kind: 'review', visionReview: false }`；普通本地审查显式 `visionReview: false`；只有明确肯定指令返回 `visionReview: true`。
  - 导出 `isVisionDenyInstruction`，`SlideIntentDecision` 增加 `revokeVisionConsent?: boolean`。
- **`useSlideCreation.ts`**：
  - `runReviewOnly` 改为 `visionWanted = visionOverride === true`，独立审查绝不回退读取 `state.media.visionReview`。
  - `action('review')` 与 `action('vision-review')` 均不再改写 `state.media.visionReview`：前者显式传 `false`，后者把 `true` 作为一次性参数传给当次 `runReviewOnly`，持久偏好保持原值（默认 `false`）。
  - `submit` 在路由后检测 `decision.revokeVisionConsent || isVisionDenyInstruction(text)` 即调用 `revokeVisionReviewConsent()`，将 `state.media.visionReview` 与 `state.design.media.visionReview` 置 `false` 并 `persist()` 落盘；`review` 分支以 `decision.visionReview === true` 作为一次性参数调用 `runReviewOnly`（明确肯定聊天指令也不持久化偏好）。
  - 防自动恢复：`restore()` 将恢复的 `media.visionReview`（及 `design.media.visionReview`）强制重置为 `false`（重开需重新显式勾选）；`startOperation` 新批次与 `resetBatchIds()` 同步重置 `media.visionReview = false`（与既有付费生图 `generate:false` 同生命周期）。用户在当前批次 `preview` 中显式勾选复选框（`setMedia({ ..., visionReview: true })`）后点击 `generate` 的本轮复核授权保持不变（`generate` 仍读取 `state.media.visionReview`）。

### 新增/复跑测试与结果

- **Node 路由回归**（`tests/slideIntent.test.mjs` 新增 1 项共 5 项，含 8 条否定、5 条疑问、5 条引用、6 条普通本地审查、11 条明确肯定断言）：与 `slideVisualPlan.test.mjs`、`slideReview.test.mjs`、`slideQc.test.mjs`、`slideSvg.test.mjs`、`pptMasterAssets.test.mjs` 一起 `node --test` 运行 **25/25 通过**。
- **新增浏览器无外发回归** `tests/slideVisionConsentBrowser.mjs`（在干净 Vite 1450 上运行通过）：
  - 不替换审查器，直接使用真实 `runVisualReview` + 真实 Canvas 截图 + `lightrAgentService.get()` 返回 `supportsVision: true`；以 `lightrAgentService.complete` 收到 `images`/`allowImages: true` 的调用次数作为实际截图外发硬指标。任何误传 `visionReview: true` 的路径都会被真实发出截图并立即被测试捕获。
  - Part A（控制器级）：① 旧草稿持久 `media.visionReview: true` 恢复后即为 `false`；② 内存遗留 `media.visionReview = true` 下分别输入 2 种否定、“能否用视觉模型检查？”、“可以用视觉模型审查吗？”、“他说‘用视觉模型审查’…”、“视觉审查一下排版”、“检查遮挡和对比度”与 `action('review')`，截图外发次数全部为 **0**；否定后持久 `media.visionReview` 为 `false`，随后再触发本地审查/规则审查也不自动恢复。③ 一次性按钮 `action('vision-review')` 在偏好为 `false` 时当次真实外发 1 次（`visualModelUsed === true`），但运行后内存与 localStorage 中 `media.visionReview` 仍为 `false`；紧接着 `action('review')` 外发增量为 0。④ 明确肯定聊天“请用视觉模型复核一下截图”当次外发 1 次且不改写持久偏好，后续普通本地审查增量为 0。⑤ 用户在 `preview` 显式 `setMedia` 勾选复选框后 `action('generate')` 本轮生成复核真实使用视觉模型（保留已明确允许的本轮复核）；随后输入“不允许发送截图，只做本地检查”撤回偏好（0 外发），再发起新一批续写 `继续生成 1 页` → 确认 → 生成，`visionSends` 全程未再增加（无自动恢复）。
  - Part B（真实 `SlideEditor` + `OfficeAiPanel` 卡片）：持久 `media.visionReview: true` 遗留草稿挂载后，点击真实按钮“重新规则审查”0 外发；点击真实按钮“视觉模型复核”真实外发 1 次且 localStorage 中 `media.visionReview` 保持 `false`；再点“重新规则审查”0 外发；在真实聊天框输入“能否用视觉模型检查？”与“不要用视觉模型审查”（后者前在 localStorage 埋入遗留 `visionReview: true`）均 0 外发。
- **同端口（干净 Vite 1450）串行回归通过**：`tests/slideUnifiedAgentBrowser.mjs`（R1–R5 Part 1–4 全绿）、`tests/slideCreationBrowser.mjs`。
- **构建与类型检查**：`pnpm build`（含 `vue-tsc --noEmit` 与 Vite 生产构建）通过。
- 状态核对：分支仍为 `feature/ppt-agent-visual-engine`，HEAD 仍为 `4377c05`，未提交、未切分支、未归档。测试用的 Vite 1450 已在测试后停止。

## 4.6 分栏图片画框几何修复（最终验收实测反馈）

### 实测问题

用户实测 `tests/slideUnifiedAgentBrowser.mjs` 的 `rich-doc`（截图 `%TEMP%/visual-rich-doc.jpg`）：第 2 页 `presentation_core:editorial_split` 标题「屋顶光伏与厂区储能场景」`x=48, width=336, y=69.6`（右缘 384），右侧图片却在 `x=333, y=72`——标题末尾压到图片上，且图片左移越过中间竖向分隔线（rail `x=414, width=3`）。

### 根因（精确到坐标单位）

`pptMaster.ts` 的 `computePictureBoundsSvg` 输入 `svgBox` 是 **SVG viewBox(1280×720)** 坐标，但函数内计算位置时写了：

```ts
x = Math.round((x + w / 2) * 0.75 - logicalW / 2) // (x+w/2) 乘了 0.75 变成逻辑中心坐标
y = Math.round((y + h / 2) * 0.75 - logicalH / 2)
```

而返回的宽高 `swNew = logicalW * (4/3)`、`shNew` 又是 **SVG 坐标**，且越界钳制用的是 `1280 - swNew`。于是返回值把「逻辑坐标系的 x/y」与「SVG 坐标系的 w/h」混在一个元组里；下游 `slideSvg` 的 `boxFromLocal` 对整个 `data-pptx-bounds` 再做一次矩阵缩放（×0.75）时，`x/y` 被**第二次乘 0.75**：

以 `editorial_split` 原槽位 `[592, 64, 624, 592]`、`pictureAspect = 4/3` 为例：`swNew=624`、逻辑宽 `468` → 函数内算出 `x_svg_mis = (592+312)*0.75 - 234 = 444`（这本该是逻辑像素 x），`y=96`；下游再乘 0.75 得逻辑 **`x=333, y=72`**（444×0.75=333、96×0.75=72），与实测完全吻合。同样的问题也影响所有非全幅图片槽位（`w < 1280`），左栏图 `picture_caption` 的边框面板也会因面板同步比较 `(pb center - (x+w/2))` 混用两套坐标而错位。

### 修复内容（仅改 `pptMaster.ts` 的 `computePictureBoundsSvg`）

- **统一坐标空间**：明确输入 `svgBox` 与返回值均为 **SVG viewBox(1280×720)** 坐标；SVG→逻辑像素的 `×0.75` 只在下游 `slideSvg.boxFromLocal` / `plannedPictureSize` 做一次。
- **严格包含在原槽位内、居中且边长对齐**：`swNew <= w`、`shNew <= h`（`maxT >= 3` 时用 `t = floor(maxT/3)*3` 精确整数倍数，极小槽位 `maxT < 3` 按比例内切不再强行 `Math.max(15, ...)` 放大）；先在 SVG 坐标居中 `x + w/2 - swNew/2`、`y + h/2 - shNew/2` 并取 4 的倍数，再严格钳制在 `[x, x+w-swNew]`、`[y, y+h-shNew]` 内（max 端向下取整保证不越右/下边界）。因此分栏图片永远不越出自己列的槽位，不可能越过中分线或伸进相邻文字栏。
- **背景面板精确贴合**：由于新画框与原槽位严格同心（或偏移 ≤4 SVG 单位），`composeTemplateSvg` 中的 `image-panel` 背景面板同步后中心与图片框中心一致，`x/y/width/height` 与最终图片完全重合，且 `layerOrder` 中面板位于图片下方。
- **不拉伸且预裁与画框比例一致**：`plannedPictureSize` 返回 `{ sw*0.75, sh*0.75 }`（与新 SVG 画框经 `×0.75` 后的逻辑宽高严格相等）。`useSlideCreation` 用 `fitSlideImage(raw, item, box, 'cover'|'contain')` 把原图按比例裁切/等比缩放到同一 `box` 比例后，渲染框宽高比与图片像素比完全一致；`fit` 保持 `'cover'`（Konva `crop`、`SlidePreview` `object-fit: cover`、PPTX `sizing: cover` 三端均居中裁切不拉伸）或 `'contain'`（Konva 等比居中缩放、`SlidePreview` `object-fit: contain`、PPTX `sizing: contain`，亦不拉伸）。覆盖 4:3、16:9、3:4 以及 3:1 超宽、3:5 竖图等不同原图比例。
- **全幅背景与文字蒙版不受影响**：全幅槽位 `w >= 1280`（如 `hero_full` `[0,0,1280,720]`）仍直接返回原槽位，背景图铺满 `960×540`，`#0B1120` 蒙版 `opacity <= 0.78` 位于图片之上，标题文本在 `page.elements` 资产层之上。

### 新增自动化断言与验证结果

- **纯 Node 断言**（`tests/pptMasterAssets.test.mjs` 新增 3 项，附 `node:zlib` 生成带真实 IHDR/IDAT/CRC 的 PNG 数据 URL）：
  1. `computePictureBoundsSvg` 对 6 种槽位（右栏、左栏、左右半幅 bleed、横幅、小槽）× 9 种比例（`4:3/16:9/3:4/9:16/8:9/1/0.6/2.4/undefined`）输出全部严格包含在原槽位内、宽高比误差 `<0.03`；全幅 `[0,0,1280,720]` 原样返回；`plannedPictureSize` 与 SVG 画框 `×0.75` 逻辑尺寸严格相等。
  2. `editorial_split` 用实测原题「屋顶光伏与厂区储能场景」在 3 种原图比例（4:3、3:1 超宽、3:5 竖图）× 4 种画框/裁切（`4:3 cover`、`16:9 cover`、`3:4 cover`、`4:3 contain`）组合下：图片 `x >= 444`（在分隔线 414..417 右侧）、`x+width <= 912`、`y ∈ [48, 492]`、`fit ∈ {cover, contain}`；每个文本框按 `measureTextHeight` 计算的包围盒与图片重叠面积严格为 `0`，且文字框右缘 `<=384`、标题右缘与图片左缘间距 `>=20`（实际 60px）；背景面板与图片框 `x/y/width/height` 重合且 `layerOrder` 在图片下方；渲染框比例与预裁框比例误差 `<0.005`。
  3. `picture_caption` 左图（`<=612`）右文零重叠、`editorial_bleed:split_bleed` 左半幅图（`<=480`）右文零重叠、`hero_full` 全幅背景 `960×540` + 暗色蒙版 `layerOrder` 在图片之上 + 标题在 `elements` 层的完整堆叠验证。
- **真实浏览器端到端断言**：在 `tests/slideUnifiedAgentBrowser.mjs` Part 2 的真实 `rich-doc` 生成结果上新增 `richColumnCheck`（用浏览器 Canvas 真实 `measureTextHeight` 计算文本框），断言所有非全幅图片（含 `editorial_split`、`picture_caption`）与全部文本框零重叠、`fit` 非拉伸、不越画布，且 `editorial_split` 图 `x>=444`、`x+width<=912`、标题右缘与图左缘留 `>=20` 间距，`picture_caption` 图右缘 `<=612`，并专门断言第 2 页「屋顶光伏与厂区储能场景」有配图。
- **验证结果**：
  - `node --test`（`slideSvg`、`pptMasterAssets`、`slideVisualPlan`、`slideReview`、`slideQc`、`slideIntent`）：**28/28 通过**。
  - 干净 Vite（1451）上串行运行：`tests/slideUnifiedAgentBrowser.mjs`（含新几何断言）、`tests/slideVisionConsentBrowser.mjs`、`tests/slideCreationBrowser.mjs` **全部通过**。实测 `rich-doc` 编译输出摘要：第 1 页 `hero_full` 图 `[0,0,960,540]`；第 2 页 `editorial_split` 图变为 **`[444,96,468,351,cover]`**（标题框 `[48,69.6,336]` 右缘 384，间距 60px，分隔线 414..417 完整露出）；第 4 页 `picture_caption` 图 `[48,60,564,423,cover]`（标题 `[666,91.9,222]`，间距 54px）。
  - `pnpm build`（`vue-tsc --noEmit` + Vite 生产构建）通过。
  - 修复后同版式渲染图已生成保存至 `%TEMP%/visual-rich-doc-fixed.jpg`（经人工肉眼复核：第 2 页标题与正文居左栏、分隔线完整可见、图片完整居右栏面板内；第 4 页左图右文分明；第 1 页全幅背景蒙版不变），可与原 `%TEMP%/visual-rich-doc.jpg` 对照。
- **状态核对**：分支 `feature/ppt-agent-visual-engine`，HEAD `4377c05` 不变；未提交、未归档、未切分支；测试 Vite 1451 已停止；未启用任何真实服务。

## 5. 未做事项、已知限制与阻塞说明

1. **未调用真实付费模型、真实视觉模型或真实公网图库**：遵守“不使用真实付费服务、不默认外发”的约束，所有模型补全与图片 HTTP/IPC 均在测试内 mock；因此“真实视觉模型对真实截图的判断质量”未在本地联调，仅验证了截图生成、图像编码、服务端门控、请求载荷格式、目标页限定修复与复查链路。
2. **未启动打包后的桌面应用做真实 Tauri IPC 联调**：默认 `src-tauri/target` 被正在运行的 `lightr-vibe.exe`（PID 19276）占用（不杀该进程），Rust 侧逻辑已通过 lib 单测直接验证，前端通过严格对齐 Rust 契约的有状态 IPC 模拟器在真实 `SlideEditor`/`OfficeAiPanel` Vue 组件上验证。在真实桌面窗口中切换多标签、窗口缩放与系统剪贴板等系统级交互建议在后续手动验收中补测。
3. **Lightr 自身 PPTX 导入器对 `<c:chart>` 的回读限制**：`officeSlideImport.ts` 能将文本、形状、表格、图片按 1:1 原生回读，但对 `<c:chart>` graphicFrame 记为 `skipped`（`图表、媒体或复杂形状`），这是既有导入能力边界（不在本次“重写导入器”范围）。R4 的“导出重开图表可独立编辑”在 PPTX/OOXML 层面由原生 `<c:chart>` + `chartN.xml`（可在 PowerPoint/WPS 中独立编辑数据与图表）满足。
4. **复杂曲线的局部栅格化本质**：复杂 `<path>` 曲线本身若走栅格降级会成为有界光栅图片（同 ID 记录在 `fallbacks.replaceAssetIds`），标题、正文与数据图表保持原生可编辑；无局部栅格化器时保留原生近似形状层。两者均可在卡片中单独回退。
5. **兄弟分支未合并**：仓库存在另一分支 `feat/ppt-master-integration`（`870ef29`，他人/另一任务实现的 `ppt_master_*`/`slide_deck_replace`）。本任务未合并、未 cherry-pick，避免与当前任务的原子提交/幂等/稳定 ID 契约冲突。后续合并两条线时需统一 MCP 工具命名与 `slide_deck_apply_pages`/`slide_deck_replace` 契约。
6. **分支与提交状态**：分支 `feature/ppt-agent-visual-engine`，HEAD `4377c05` 未变，未执行 `git commit`/`git merge`/`git archive` 或 Trellis 归档。`task.json` 的 `status` 保持 `in_progress` 待用户确认后再收尾。

## 6. 主会话验收
上述提交状态为 OpenCode 交接时的记录。主会话独立复测了 28 项 Node 测试、44 个上游资源校验、10 项幻灯片与 2 项视觉授权 Rust 测试，以及真实 Vue 组件的统一创作和截图隐私浏览器流程。模型、外部图片和 Tauri IPC 使用模拟响应。未调用真实模型或外部图片服务，未在 PowerPoint 中实机重开。

[分栏修复前](visual-before.jpg) · [分栏修复后](visual-after.jpg)。两图使用同一测试大纲和模拟图片，缩略图缩放比例不同。复测第 2 页标题右缘 384，图片左缘 444，净间距 60。第 4 页图片右缘 612，标题左缘 666，净间距 54。