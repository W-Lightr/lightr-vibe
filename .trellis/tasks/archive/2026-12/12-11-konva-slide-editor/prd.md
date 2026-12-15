# Vue-Konva 演示编辑器与 pptx 导出

## Goal

把 Office 工作区的演示模式从占位升级为可视化幻灯片编辑器：多页、文本元素拖拽、属性调整，并导出真实 `.pptx`。

## Background / 已确认事实

- Office 工作区已有文档/表格/演示三模式；演示模式当前是 `OfficeComingSoon` 占位。
- 文档模式 Tiptap + docx、表格模式 Univer + xlsx 已完成。
- Vue-Konva 支持 Vue 3 局部组件：`Stage` / `Layer` / `Rect` / `Text`，可从 `vue-konva/core` 按需引入。
- PptxGenJS 支持浏览器端生成 `.pptx`，16:9 布局，`slide.addText` 支持位置/尺寸/字号/颜色。
- 本阶段不接 AI；演示模式右侧 AI 面板保持「下一阶段」占位。

## Requirements

- R1：演示模式使用 Vue-Konva 画布，不再显示占位。
- R2：支持多页幻灯片：新建、切换、删除（至少保留 1 页）。
- R3：画布为 16:9（800 × 450 px 编辑坐标）。
- R4：支持添加文本元素；文本可拖拽移动。
- R5：选中文本后可编辑文本内容、字号、颜色。
- R6：支持删除选中文本元素。
- R7：左侧/顶部提供幻灯片缩略图列表。
- R8：导出所有页为真实 `.pptx`：
  - 16:9 布局
  - 文本位置/尺寸/字号/颜色映射
  - 文件名 `演示文稿.pptx`
- R9：组件卸载时清理 Konva 实例。
- R10：`pnpm build` 通过。

## Acceptance Criteria

- [x] AC1：演示模式显示 Konva 画布。
- [x] AC2：可新建/切换/删除幻灯片。
- [x] AC3：可添加文本并拖拽移动。
- [x] AC4：可修改文本内容、字号、颜色。
- [x] AC5：可删除选中文本。
- [x] AC6：点击「导出 PPT」下载 `.pptx`。
- [x] AC7：导出的 pptx 包含多页与文本内容。
- [x] AC8：`pnpm build` 通过。

## Out of Scope

- 图片/形状/图表/表格元素。
- 缩放/旋转/多选/对齐吸附。
- 幻灯片母版/主题。
- AI 演示生成工具。
- pptx 导入。
