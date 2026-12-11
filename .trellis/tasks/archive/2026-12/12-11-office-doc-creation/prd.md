# AI Office 文档创作入口与工作区

## Goal

在首页新增「文档创作」入口，点击后打开独立 Office 窗口；窗口内提供 Word / 表格 / 演示三种工作区骨架，先落地一个可用的可视化 Word 编辑器，为后续 Lightr Agent + 文档引擎接入打底。

## Background / 已确认事实

- 首页是 `src/views/HomeView.vue`，当前只有「编码」一个入口，配置数组 `features` 驱动渲染。
- 已有独立窗口范式：`src/utils/settingsWindow.ts` 使用 `WebviewWindow` 创建单例 `settings-window`，并在 `tauri://created` 后调用 `window_apply_rounded`。
- 路由是 `src/router/index.ts`；独立设置窗口使用 `/settings-window`，不挂 `WorkspaceShell`。
- 项目无 Tiptap / Univer / Konva 依赖；当前质量规范要求「无必要不新增依赖」。
- 项目是 Vue 3 `<script setup>` + TypeScript strict + Pinia + Tailwind v4 + naive-ui。
- 调研结论：GenOffice 的 UI 是 React，不可直接搬入；底层 Tiptap/Univer/Konva 可后续以 Vue 绑定重做。本切片不引入这些重依赖。

## Requirements

- R1：首页新增「文档创作」入口卡片，与「编码」并列，使用 lucide 图标与现有卡片样式。
- R2：点击「文档创作」在桌面端打开独立窗口，不切换主窗口路由；重复点击只聚焦已有窗口，不重复创建。
- R3：独立窗口标题为「文档创作」，无边框、可拖拽、右上角提供最小化 / 最大化 / 关闭。
- R4：浏览器 dev 环境无法创建窗口时，回退到页内 `/office` 路由。
- R5：Office 窗口内提供三种模式：文档、表格、演示；左侧栏可切换。
- R6：文档模式提供可用的可视化编辑器：
  - 标题输入
  - 工具栏：撤销、重做、加粗、斜体、下划线、H1/H2、无序列表、有序列表、左/中/右对齐
  - contenteditable 编辑区，支持中文输入
  - 字数统计
  - 本地自动保存草稿（localStorage），刷新窗口后恢复
- R7：表格 / 演示模式先提供明确的空状态占位，不伪造可用功能。
- R8：右侧提供 Lightr Agent 面板骨架，显示当前为「Office 工具接入中」，输入框与快捷动作可见但发送时给出明确提示，不假装 AI 已可用。
- R9：不新增运行时依赖；不改 Rust / Tauri 后端；不触碰 GenOffice 代码。
- R10：`pnpm build` 通过。

## Acceptance Criteria

- [x] AC1：首页显示「文档创作」卡片，样式与「编码」卡片一致。
- [ ] AC2：桌面端点击后打开独立窗口；再次点击只聚焦，不产生第二个窗口。*（已实现；需 `pnpm dev:tauri` 实机确认）*
- [ ] AC3：独立窗口可拖拽、最小化、最大化/还原、关闭。*（已实现并补 `capabilities/office.json`；需实机确认）*
- [x] AC4：浏览器 dev 点击后进入 `/office` 页内工作区。
- [x] AC5：Office 窗口左侧可在文档/表格/演示之间切换。
- [x] AC6：文档模式可输入标题和正文，工具栏格式操作生效，字数实时更新。
- [x] AC7：关闭并重新打开窗口后，文档标题与正文从本地草稿恢复。
- [x] AC8：表格/演示模式显示清晰的「下一阶段接入」空状态。
- [x] AC9：AI 面板发送时提示「Office 工具尚未接入」，不产生虚假回复。
- [x] AC10：`pnpm build` 通过。

## Out of Scope

- Tiptap / Univer / Konva 真实编辑器内核接入。
- docx/xlsx/pptx 导入导出。
- Lightr Agent 的 Office MCP 工具与 Skill 注入。
- 多文档管理、云同步、协作、版本历史。
- 表格/演示的真实编辑能力。

## Open Questions

- 无阻塞性产品决策；后续阶段再确认 GenOffice 引擎依赖策略。
