# Office AI 修改撤销与快照

## Goal

为 Word / Excel / PPT 的 AI 修改保存前快照，提供「撤销 AI 修改」按钮，降低 Agent 改错的实际风险。

## Background / 已确认事实

- 三类文档的 AI 修改都经过 Rust ops：
  - `office_doc_apply_ops`
  - `slide_deck_apply_ops`
  - `sheet_apply_cells`
- 每次 ops 成功后都会 emit 事件，前端编辑器同步更新。
- 手动编辑走 `*_update` / `*_sync_update`，不经过 ops。
- 当前没有历史记录，AI 改错只能手工恢复。

## Requirements

- R1：Rust 为每个文档/deck/sheet 保存最近 20 次 AI ops 前的完整快照。
- R2：只有 ops 成功后才入栈；失败不入栈。
- R3：新增命令：
  - `office_doc_undo`
  - `slide_deck_undo`
  - `sheet_undo`
- R4：撤销时恢复上一份快照并 emit 对应事件：
  - `office://document`
  - `office://slides`
  - `office://sheet`
- R5：无历史时返回明确错误，不修改当前状态。
- R6：AI 面板增加「撤销 AI 修改」按钮，按当前 mode 调用对应撤销命令。
- R7：撤销成功 toast；失败 toast 原因。
- R8：历史只覆盖 AI ops，不记录手动编辑。
- R9：`cargo check` / `pnpm build` 通过。

## Acceptance Criteria

- [x] AC1：AI 修改后点击撤销，文档恢复上一版。
- [x] AC2：表格 AI 修改后可撤销。
- [x] AC3：演示 AI 修改后可撤销。
- [x] AC4：无历史时撤销给出提示且不改变内容。
- [x] AC5：手动编辑不被记录为 AI 快照。
- [x] AC6：`cargo check` / `pnpm build` 通过。

## Out of Scope

- 完整版本历史列表 / 命名版本。
- 手动编辑撤销栈。
- 持久化历史到磁盘。
- 多用户协同撤销。
