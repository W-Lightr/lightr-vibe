# Design — Lightr Agent 表格工具链 POC

## 架构

```text
SheetEditor.vue
  ├─ univerAPI.getActiveWorkbook().getActiveSheet().getDataRange().getValues()
  ├─ univerAPI.addEvent(CommandExecuted) → 防抖同步
  ├─ sheet_sync_register/update → Rust
  └─ listen office://sheet → getRange(...).setValues(values)

Rust office.rs
  ├─ SheetState { sheetId, sheetName, values, updatedAt }
  ├─ sheet_sync_register/update/active/apply_cells commands
  ├─ apply_sheet_ops
  └─ office::call_tool 新增 sheet_get_values / sheet_apply_cells

lightr-office-mcp
  └─ tools/list 增加 sheet_get_values / sheet_apply_cells

OfficeAiPanel(mode='sheet')
  └─ useOfficeAgent('sheet')
```

## 数据模型

```ts
interface SheetSnapshot {
  sheetId: string
  sheetName: string
  values: unknown[][]
  updatedAt: number
}
```

- values 是二维数组，行/列从 0 开始。
- Rust 用 `serde_json::Value` 保存，校验数组结构。

## Ops 契约

```ts
type SheetOp =
  | { op: 'set_cell'; row: number; col: number; value: unknown }
  | { op: 'set_range'; startRow: number; startCol: number; values: unknown[][] }
  | { op: 'append_row'; values: unknown[] }
  | { op: 'replace_values'; values: unknown[][] }
  | { op: 'clear_range'; startRow: number; startCol: number; endRow: number; endCol: number }
```

- `set_cell` 自动扩展行/列。
- `set_range` 从 start 开始覆盖；不足的单元格保留。
- `append_row` 追加到末尾。
- `clear_range` 置为 null。
- 索引非法返回错误，sheet 不变。

## 前端同步

- `syncSheet()`：`sheet.getDataRange().getValues()` → `updateSheetSnapshot(...)`。
- `CommandExecuted` 事件后 400ms 防抖同步。
- 监听 `office://sheet`：若 values 不同，`sheet.getRange(0, 0, rows, cols).setValues(values)`。
- 应用远端 values 时设置 `applyingRemote` 标志，避免 CommandExecuted 再次同步。

## 关键取舍

1. **只同步活动工作表**：MVP 足够，多 sheet 后续扩展。
2. **二维数组模型**：简单、与 SheetJS 导出一致，适合 AI 操作。
3. **复用 office MCP**：不新增 companion 进程。
4. **CommandExecuted 事件**：比轮询更及时，避免无意义同步。

## 风险与缓解

- Univer 事件在 setValues 后触发：`applyingRemote` 标志抑制回写。
- 大表同步体积：MVP 接受；后续限制范围/分页。
- 公式显示值 vs 公式文本：`getValues()` 取显示值；MVP 接受。
