# 决策更新：外部 GenOffice 依赖与软件内可视化编辑器

- Date: 2026-12-11
- Trigger: 用户确认「希望软件内要有可视化编辑器」，并询问是否必须外部安装 GenOffice。

## 结论

### 1. 是否外部安装 GenOffice？

取决于是否要求高保真 Office 格式往返：

| 目标 | 是否需要外部安装 GenOffice |
|---|---|
| 只用 MCP/CLI 生成和编辑真实 `.docx/.xlsx/.pptx` | **需要**。当前 CLI 随 GenOffice 桌面应用分发，engine 包未发布 npm。 |
| 软件内自研可视化编辑器，生成新文件为主 | **不需要**。可用 Tiptap / Univer / Vue-Konva + docx / SheetJS / PptxGenJS。 |
| 软件内可视化编辑器 + 高保真读写已有 Office 文件 | 短期需要 GenOffice 引擎；中期应 vendor GenOffice TS 引擎到 Node sidecar，从而去掉用户外部安装。 |

### 2. 用户要求软件内可视化编辑器后的推荐路线

不再把「纯 MCP 工具化」作为最终产品形态，而是调整为：

> **应用内可视化编辑器 + 可选/内置 GenOffice 引擎 + Agent 对话编辑**

即：

```text
用户
  → lightr-vibe 内置 Office Tab
      → Word 编辑器：Tiptap
      → Excel 编辑器：Univer Sheets
      → PPT 编辑器：Vue-Konva / Fabric.js
  → Agent 修改文档 JSON 模型
  → 导出/导入适配器
      → 轻量路径：docx / SheetJS / PptxGenJS
      → 高保真路径：GenOffice CLI/MCP 或 vendor engine sidecar
```

## GenOffice 实际使用的编辑器组件（已核实）

从 `apps/docs/package.json`、`apps/sheets/package.json`、`apps/slides/package.json`、`apps/markdown/package.json` 核实：

| GenOffice App | 前端编辑器 | 版本 | 绑定 | 文档引擎 |
|---|---|---|---|---|
| Docs | Tiptap / ProseMirror | `@tiptap/core` 3.31.0 | `@tiptap/react` 3.31.0 + React 19 | `@genoffice/docx-engine` |
| Sheets | Univer Sheets | `@univerjs/core` 0.25.1 + `preset-sheets-core` 等 | React 19（Univer 核心本身框架无关） | `@genoffice/xlsx-gateway` + Rust `xlsx-engine` sidecar |
| Slides | Konva | `konva` 9.3.20 | `react-konva` 19.0.10 + React 19 | `@genoffice/pptx-engine` / `pptx-ops` / `pptx-render` |
| Markdown | Tiptap + CodeMirror | Tiptap 3.31.0 | `@tiptap/react` + React 19 | `@genoffice/docx-engine` |
| 3D/图表辅助 | three.js | 0.186.1 | React 19 | pptx-render |

关键点：GenOffice 用的是 **React 绑定**，不是 Vue 组件；但底层编辑器核心大多是框架无关的：

- Tiptap 有官方 `@tiptap/vue-3`
- Univer 有 `@univerjs/ui-adapter-vue3`
- Konva 有 `vue-konva`

所以我们可以用**同一批底层开源库的 Vue 绑定**实现软件内可视化编辑器，但工具栏、面板、状态管理、文件适配层需要自研，不能直接复用 GenOffice 的 React UI。

## 推荐技术栈

| 模块 | 可视化编辑器 | 轻量导出/导入 | 高保真导出/导入 |
|---|---|---|---|
| Word | Tiptap + Vue 3 | `docx` / HTML/Markdown | GenOffice `docx-engine` |
| Excel | Univer Sheets + Vue 3 adapter | SheetJS `xlsx` / Univer 导出 | GenOffice `xlsx-gateway` + Rust xlsx sidecar |
| PPT | Vue-Konva 或 Fabric.js | PptxGenJS | GenOffice `pptx-engine` / `pptx-ops` / `pptx-render` |

Context7 已核对当前文档：
- Univer 支持 `createUniver` + `UniverSheetsCorePreset`，并有 Vue 3 adapter。
- Tiptap 有 Vue 3 `useEditor` / `EditorContent` 模式。
- Vue-Konva 支持 `v-stage` / `v-layer` / `v-rect` / `v-text` 等组件，适合做幻灯片画布。

## 重要取舍

### 不安装 GenOffice 的方案

优点：
- 软件完全自包含
- UI 体验可控
- 启动和分发简单
- 适合“新建文档 + AI 生成 + 轻编辑”

缺点：
- 打开复杂已有 Office 文件再保存，保真度有限
- 批注、修订、复杂样式、分页、图表、公式、SmartArt、主题继承等很难完全保留
- 需要长期维护三套导入导出适配器

### 保留 GenOffice 引擎的方案

优点：
- 原生 `.docx/.xlsx/.pptx`
- 字节保真
- AI Agent 可通过成熟 ops/check/render 工作流工作

缺点：
- 当前 MCP/CLI 路线需要用户安装 GenOffice 桌面应用
- 若去掉外部安装，需要 vendor GenOffice 私有 workspace 源码并做 Node/tsx sidecar，工程量和许可合规成本明显增加
- 可视化 UI 仍然要自研；GenOffice 的 React/Electron UI 不适合直接搬入 Vue/Tauri

## 推荐分阶段方案

### Phase 1：可视化 MVP，不需要用户安装 GenOffice

目标：在软件内看到和编辑三类文档。

- 新建 Office Tab
- Word：Tiptap 编辑 Markdown/HTML
- Excel：Univer Sheets 编辑工作簿
- PPT：Vue-Konva 做幻灯片画布
- Agent 直接修改编辑器 JSON 文档模型
- 导出：先支持新文件导出，不承诺复杂 Office 文件保真

### Phase 2：高保真引擎可选启用

- 设置页增加 Office Engine：
  - `Built-in lightweight`
  - `GenOffice CLI/MCP`
- 如果用户已安装 GenOffice，则启用高保真导入/导出
- Agent 工具根据当前引擎选择路径

### Phase 3：去掉外部依赖

- vendor GenOffice Apache-2.0 engine 源码
- 构建 Node sidecar
- 保留自研 Vue 可视化 UI
- 将 GenOffice 作为隐藏文档引擎
- 必须处理 LICENSE / NOTICE / 第三方声明 / 商标重命名

## 给用户的直接回答口径

- **短期 MVP**：不需要外部安装 GenOffice，但保真度有限，适合新建和轻编辑。
- **要真正高保真 Office 文件**：当前官方 CLI 路线需要外部安装 GenOffice，或者我们把它的源码内置进软件。
- **既然你要求软件内可视化编辑器**：推荐采用自研 Vue 编辑器 + GenOffice 可选高保真引擎的混合架构。
