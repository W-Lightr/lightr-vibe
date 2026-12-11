# Implement — Lightr Agent 表格工具链 POC

## 执行顺序

1. **共享类型**
   - `src/types/office.ts` 增加 `SheetSnapshot`。

2. **Rust**
   - `office.rs` 增加 SheetState / registry / commands。
   - `apply_sheet_ops` 实现 set_cell / set_range / append_row / replace_values / clear_range。
   - `office::call_tool` 增加 sheet_get_values / sheet_apply_cells。
   - `mcp_servers_for()` 注入条件加 `has_active_sheet()`。
   - `lightr_office_mcp.rs` tools/list 增加两个工具。
   - companion bridge classify 增加工具名。

3. **前端服务**
   - `officeService.ts` 增加 register/update/active/listen sheet snapshot。
   - `useOfficeAgent(mode)` 支持 sheet system prompt。
   - `OfficeAiPanel` mode 支持 sheet，表格模式真实对话。
   - `OfficeWorkspaceView` 表格模式渲染 OfficeAiPanel(mode='sheet')，移除占位。

4. **SheetEditor**
   - onMounted：创建 Univer 后注册 snapshot。
   - `CommandExecuted` 监听 + 400ms 防抖同步。
   - 监听 `office://sheet` → `setValues` 回写，`applyingRemote` 抑制回写。
   - 卸载清理事件/监听。

5. **验证**
   - `cargo check`。
   - `cargo build --bin lightr-office-mcp` + tools/list。
   - `pnpm build`。
   - Tauri 实机：表格模式让 Agent 改单元格/追加数据，表格更新。

## 关键文件

- `src-tauri/src/office.rs`
- `src-tauri/src/bin/lightr_office_mcp.rs`
- `src-tauri/src/acp.rs`
- `src-tauri/src/acp/companion_bridge.rs`
- `src/services/officeService.ts`
- `src/composables/useOfficeAgent.ts`
- `src/views/office/components/OfficeAiPanel.vue`
- `src/views/office/components/SheetEditor.vue`
- `src/views/office/OfficeWorkspaceView.vue`
- `src/types/office.ts`

## 验证结果

- `cargo check` / `pnpm build`：通过。
- `lightr-office-mcp` tools/list：包含 `sheet_get_values` / `sheet_apply_cells`。
- **Tauri 实机（WebView2 CDP）**：表格模式发送「把 B3 单元格设为 250，并在 A3 写入 合计」，Agent 读取当前两行数据后用 `append_row` 追加第 3 行并写入 A3/B3；Univer 表格同步显示「合计 / 250」。
- `sheet_sync_active` 返回更新后的二维 values，`office://sheet` 事件回写生效。
- 未验证：多工作表、公式文本同步、图表 op。

## 回滚点

- 移除 sheet registry/工具与前端同步，恢复表格 AI 占位。
- 不影响 Word/PPT。
