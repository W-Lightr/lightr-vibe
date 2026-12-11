# Design — Lightr Agent 演示文稿工具链 POC

## 架构

```text
SlideEditor.vue
  ├─ slides / activeSlideId
  ├─ watch → slide_deck_update
  └─ listen office://slides → 更新 slides/activeSlideId

Rust office.rs
  ├─ SlideDeckState { deckId, slides, activeSlideId, updatedAt }
  ├─ slide_deck_register/update/active/apply_ops commands
  ├─ apply_slide_ops
  └─ office::call_tool 新增 slide_get / slide_apply_ops

lightr-office-mcp
  └─ tools/list 增加 slide_get / slide_apply_ops

OfficeAiPanel(mode='slide')
  └─ useOfficeAgent('slide')
       └─ system prompt 指向 slide_get / slide_apply_ops
```

## 数据模型

```ts
interface SlideTextElement {
  id: string
  x: number
  y: number
  width: number
  text: string
  fontSize: number
  fill: string
}
interface SlidePage {
  id: string
  title: string
  elements: SlideTextElement[]
}
interface SlideDeckSnapshot {
  deckId: string
  slides: SlidePage[]
  activeSlideId: string
  updatedAt: number
}
```

- 前端与 Rust 共享同名 camelCase 字段。
- Rust 用 `serde_json::Value` 保存 slides，只校验数组结构。

## Ops 契约

```ts
type SlideOp =
  | { op: 'set_active_slide'; index: number }
  | { op: 'set_slide_text'; slideIndex: number; elementIndex: number; text: string }
  | { op: 'set_slide_element'; slideIndex: number; elementIndex: number; patch: Partial<SlideTextElement> }
  | { op: 'add_text'; slideIndex: number; text: string; x?: number; y?: number; width?: number; fontSize?: number; fill?: string }
  | { op: 'delete_text'; slideIndex: number; elementIndex: number }
  | { op: 'add_slide'; title?: string }
  | { op: 'delete_slide'; slideIndex: number }
  | { op: 'replace_deck'; slides: SlidePage[]; activeSlideId?: string }
```

- 索引越界返回错误，deck 不变。
- `add_text` 生成 `slide-text-<ms>-<n>` id。
- `delete_slide` 至少保留 1 页。
- 成功后更新 `updatedAt` 并 emit `office://slides`。

## 关键取舍

1. **复用 office MCP**：slide 工具并入 `lightr-office`，避免新增 companion 进程。
2. **索引定位**：POC 用 slideIndex/elementIndex，Agent 先 `slide_get` 再操作。
3. **前端 watch 同步**：SlideEditor 的 slides 变化防抖同步 Rust；Rust ops 事件回写时比较 JSON 避免循环。
4. **演示 AI 面板复用**：`useOfficeAgent(mode)` 只切换 system prompt 与活动检查。

## 风险与缓解

- 编辑冲突：Agent 应用 ops 时用户正在编辑，可能覆盖；POC 接受。
- 大 deck：`slide_get` 返回全量；后续加摘要/分页。
- 事件循环：远程快照应用后比较 JSON，相同则跳过同步。
