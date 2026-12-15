# Design — Office AI 修改撤销与快照

## 架构

```text
AI ops
  → Rust apply_*_ops
      ├─ 成功：previous state 入 history
      └─ emit 事件
  → 前端编辑器同步

AI 面板「撤销」
  → office_doc_undo / slide_deck_undo / sheet_undo
      ├─ pop history
      ├─ 恢复 state
      └─ emit 事件
  → 前端编辑器同步
```

## 历史存储

```rust
static HISTORY: OnceLock<Mutex<HashMap<String, Vec<Value>>>> = OnceLock::new();
const HISTORY_LIMIT: usize = 20;
```

- key：
  - `doc:<docId>`
  - `slide:<deckId>`
  - `sheet:<sheetId>`
- value：完整 state 的 JSON 快照。
- 入栈前裁剪到 20 条。

## 入栈时机

在 `apply_ops_and_emit` / `apply_slide_ops_and_emit` / `apply_sheet_ops_and_emit`：

1. clone 当前 state
2. 应用 ops
3. 成功 → `push_history(key, serde_json::to_value(previous))`
4. 更新注册表 + emit

失败直接返回，不入栈。

## 撤销

- 取 active id 或显式 id。
- `pop_history(key)`；空则 `Err("没有可撤销的 AI 修改")`。
- `serde_json::from_value::<State>` 恢复；`updated_at = now_ms()`。
- 写回注册表，emit 对应事件。
- 不改变其他状态。

## 前端

- `officeService` 新增 `undoOfficeDocument` / `undoSlideDeck` / `undoSheet`。
- `OfficeAiPanel` 顶部增加 Undo2 图标按钮：
  - `mode` 决定调用哪个命令。
  - 成功 toast「已撤销上一次 AI 修改」。
  - 失败 toast 错误。
- 编辑器已有的 `office://*` 监听会自动应用恢复后的快照。

## 关键取舍

1. **快照在 Rust 而非前端**：AI ops 都经过 Rust，覆盖最完整。
2. **只记录 AI ops**：避免手动编辑产生大量历史；手动编辑已有编辑器自身 undo。
3. **内存历史**：POC 足够；后续可持久化/版本列表。
4. **20 条上限**：控制内存，同时允许连续撤销。
