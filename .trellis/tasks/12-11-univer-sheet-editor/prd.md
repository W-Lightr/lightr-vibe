# Univer 表格编辑器与 xlsx 导出

## Goal

把 Office 工作区的表格模式从占位升级为可用的 Univer Sheets 可视化编辑器，并支持导出真实 `.xlsx`。

## Background / 已确认事实

- Office 工作区已有文档/表格/演示三模式；文档模式已用 Tiptap + docx 导出。
- 表格模式当前是 `OfficeComingSoon` 占位。
- Univer 开源 Sheets Core preset 支持浏览器内表格编辑，`createUniver` + `UniverSheetsCorePreset` 即可挂载。
- Univer Facade API 可读取活动工作表数据范围：`fWorksheet.getDataRange().getValues()`。
- 导出 `.xlsx` 用 SheetJS `xlsx` 的 `aoa_to_sheet` + `writeFile`；不需要 Univer 商业 exchange。
- 项目无 Univer/xlsx 依赖，需要新增。

## Requirements

- R1：表格模式使用 Univer Sheets 渲染，不再显示占位。
- R2：工作区打开表格模式时自动创建空白工作簿。
- R3：表格支持 Univer 默认能力：单元格编辑、公式、格式、选区、行列操作。
- R4：顶部提供「导出 Excel」按钮。
- R5：导出当前活动工作表的数据范围为 `.xlsx`。
- R6：导出文件名默认 `工作簿.xlsx`，后续可接标题。
- R7：Univer 实例在组件卸载时 `dispose()`，避免泄漏。
- R8：浏览器/Tauri 均可运行；不涉及 Rust 改动。
- R9：`pnpm build` 通过。

## Acceptance Criteria

- [x] AC1：表格模式显示 Univer 表格编辑器。
- [x] AC2：可输入单元格、编辑公式、设置简单格式。
- [x] AC3：切换回文档/演示再切回表格，编辑器仍可用。
- [x] AC4：点击「导出 Excel」下载 `.xlsx`。
- [x] AC5：导出的文件包含当前工作表数据，可在 Excel/LibreOffice 打开。
- [x] AC6：组件卸载无报错/泄漏。
- [x] AC7：`pnpm build` 通过。

## Out of Scope

- 多工作表管理 UI。
- xlsx 导入。
- 图表/透视表/条件格式等高级能力（Univer 默认插件能用的保留）。
- Lightr Agent 表格工具。
- 与文档模式共享文档模型。
