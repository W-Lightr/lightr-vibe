# Lightr Agent 演示文稿工具链 POC

## Goal

让 Lightr Agent 通过 `lightr-office` MCP 的 `slide_get` / `slide_apply_ops` 读取并修改当前 SlideEditor 的幻灯片 JSON，实现「对话 → 演示文稿 ops → 画布实时更新」。

## Background / 已确认事实

- 文档模式已有 `office_get_document` / `office_apply_ops` + `office://document` 事件链。
- 演示模式已有 Vue-Konva SlideEditor：`slides: SlidePage[]` + `activeSlideId`。
- 当前演示模式 AI 面板是「下一阶段」占位。
- 可复用 `lightr-office-mcp` / `CompanionKind::Office`，无需新增伴生进程。
- Lightr Agent 只在有活动文档时注入 office MCP；需扩展到活动幻灯片。

## Requirements

- R1：SlideEditor 把 `{ slides, activeSlideId }` 注册到 Rust（`slide_deck_register` / `slide_deck_update`）。
- R2：Rust 新增幻灯片注册表与活动 deck。
- R3：MCP 新增：
  - `slide_get`
  - `slide_apply_ops`
- R4：`slide_apply_ops` 支持 POC ops：
  - `set_active_slide`
  - `set_slide_text`
  - `set_slide_element`（text/fontSize/fill/x/y/width）
  - `add_text`
  - `delete_text`
  - `add_slide`
  - `delete_slide`
  - `replace_deck`
- R5：ops 应用后 emit `office://slides`，SlideEditor 更新本地状态。
- R6：`mcp_servers_for()` 在有活动文档或活动幻灯片时注入 office MCP。
- R7：演示模式 AI 面板使用 `slide` 模式 system prompt，调用 slide 工具。
- R8：表格模式仍为占位。
- R9：`cargo check` / `pnpm build` 通过。

## Acceptance Criteria

- [x] AC1：SlideEditor 注册后 `slide_deck_active` 返回当前 deck。
- [x] AC2：`slide_get` 返回当前 slides JSON。
- [x] AC3：`slide_apply_ops` 的 `set_slide_text` 只改目标元素。
- [x] AC4：ops 后画布实时更新。
- [x] AC5：演示模式 AI 面板可发送 prompt 并流式显示。
- [x] AC6：Agent 能新增/修改幻灯片文本。
- [x] AC7：`cargo check` / `pnpm build` 通过。

## Out of Scope

- 图片/形状/图表元素。
- 幻灯片母版/主题。
- 表格 AI 工具。
- pptx 导入。
