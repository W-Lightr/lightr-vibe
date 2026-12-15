# Lightr Agent 表格工具链 POC

## Goal

让 Lightr Agent 通过 `lightr-office` MCP 的 `sheet_get_values` / `sheet_apply_cells` 读取并修改当前 Univer 工作表，实现「对话 → 单元格 ops → 表格实时更新」。

## Background / 已确认事实

- 表格模式已用 Univer Sheets 渲染，可编辑、可导出 xlsx。
- Univer Facade API 可读 `fWorksheet.getDataRange().getValues()`，可写 `getRange(...).setValues()`。
- Univer `univerAPI.addEvent(univerAPI.Event.CommandExecuted, ...)` 可监听编辑命令。
- Word/PPT 已有 `office`/`slide` 工具链与 `office://document` / `office://slides` 事件模式，可复用。
- 表格 AI 面板当前为「下一阶段」占位。

## Requirements

- R1：SheetEditor 把当前活动工作表 `{ sheetName, values }` 注册到 Rust（`sheet_sync_register` / `sheet_sync_update`）。
- R2：Rust 新增 sheet 注册表与活动 sheet。
- R3：MCP 新增：
  - `sheet_get_values`
  - `sheet_apply_cells`
- R4：`sheet_apply_cells` 支持 POC ops：
  - `set_cell { row, col, value }`
  - `set_range { startRow, startCol, values }`
  - `append_row { values }`
  - `replace_values { values }`
  - `clear_range { startRow, startCol, endRow, endCol }`
- R5：ops 应用后 emit `office://sheet`，SheetEditor 将新 values 写回 Univer。
- R6：`mcp_servers_for()` 在有活动文档/幻灯片/表格时注入 office MCP。
- R7：表格模式 AI 面板使用 `sheet` system prompt，调用 sheet 工具。
- R8：`cargo check` / `pnpm build` 通过。

## Acceptance Criteria

- [x] AC1：SheetEditor 注册后 `sheet_sync_active` 返回当前 values。
- [x] AC2：`sheet_get_values` 返回当前工作表数据。
- [x] AC3：`sheet_apply_cells` 的 `set_cell` 只改目标单元格。
- [x] AC4：ops 后 Univer 表格实时更新。
- [x] AC5：表格模式 AI 面板可发送 prompt 并流式显示。
- [x] AC6：Agent 能新增/修改表格数据。
- [x] AC7：`cargo check` / `pnpm build` 通过。

## Out of Scope

- 多工作表同步。
- 图表/格式/公式 op。
- xlsx 导入。
- Word/PPT 回归。
