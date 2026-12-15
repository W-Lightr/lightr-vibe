# Implement — Office AI 修改撤销与快照

## 执行顺序

1. **Rust history**
   - `office.rs` 增加 `HISTORY` / `HISTORY_LIMIT` / `push_history` / `pop_history`。
   - State 结构增加 `Deserialize`。
   - 三个 apply 函数成功后入栈。
   - 新增 `office_doc_undo` / `slide_deck_undo` / `sheet_undo` 命令。
   - `lib.rs` 注册命令。

2. **前端**
   - `officeService` 增加三个 undo 方法。
   - `OfficeAiPanel` 增加 Undo2 按钮与 `undoLast()`。
   - 成功/失败 toast。

3. **验证**
   - `cargo check`。
   - `pnpm build`。
   - Tauri 实机：三类文档各做一次 AI 修改 → 点击撤销 → 内容恢复。

## 关键文件

- `src-tauri/src/office.rs`
- `src-tauri/src/lib.rs`
- `src/services/officeService.ts`
- `src/views/office/components/OfficeAiPanel.vue`

## 验证结果

- `cargo check` / `pnpm build`：通过。
- Tauri 实机：
  - 文档：`append_paragraph` 后 blocks 11 → 12，`office_doc_undo` 恢复 11。
  - 演示：`add_text` 后第 1 页 elements 1 → 2，`slide_deck_undo` 恢复 1。
  - 表格：`set_cell` 后 rows 3 → 5，`sheet_undo` 恢复 3；UI 撤销后多余行被清除。
- 无历史时 `sheet_undo` 返回「没有可撤销的 AI 修改」，状态不变。
- 修复：SheetEditor 应用远端快照时先清理旧范围 + 缓冲，避免撤销后旧行残留。
- 备注：本轮模型 provider 返回过 502 Bad Gateway，AI 对话失败；撤销链路改用直接 ops + undo 验证。

## 回滚点

- 移除 history 与 undo 命令/按钮，行为回到无撤销。
- 不影响现有 AI ops。
