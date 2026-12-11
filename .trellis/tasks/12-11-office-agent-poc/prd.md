# Lightr Agent Office 工具链 POC

## Goal

让内置 Lightr Agent 通过 `lightr-office` MCP 读取并修改 Office 窗口当前打开的 Tiptap 文档 JSON，实现「对话 → 结构化 ops → 编辑器实时更新」的最小闭环。

## Background / 已确认事实

- Office 窗口是独立 WebView；主窗口的 ACP 会话与 store 不能直接复用。
- Lightr Agent 由 goose-acp 承担，工具通过 `session/new.mcpServers` 注入。
- 项目已有伴生 MCP 模式：`lightr-ask-mcp` / `lightr-browser-mcp` / `lightr-kb-mcp`，经 loopback socket + token 回连主进程。
- `mcp_servers_for()` 已按引擎合并内置 MCP；`companion_bridge` 已支持多 kind 鉴权与路由。
- 当前 WordEditor 已有 Tiptap JSON 文档模型与 `.docx` 导出。
- 本阶段只做 Word 文档，不涉及表格/PPT。

## Requirements

- R1：Office 窗口把当前 Tiptap JSON 注册到 Rust 主进程（`office_doc_register` / `office_doc_update`）。
- R2：新增伴生 MCP `lightr-office-mcp`，暴露：
  - `office_get_document`
  - `office_apply_ops`
- R3：伴生 MCP 通过现有 companion bridge 回连主进程，使用独立 `office` token；不暴露任意 shell。
- R4：仅当存在活动 Office 文档时，给 `lightr_agent` 会话注入 `lightr-office` MCP。
- R5：`office_apply_ops` 支持 POC ops：
  - `set_title`
  - `replace_document`
  - `append_paragraph` / `insert_paragraph`（可带 level）
  - `replace_paragraph`
  - `replace_text`（可 all）
- R6：ops 应用后主进程 emit `office://document`，Office 窗口用 `setContent(..., { emitUpdate: false })` 更新 Tiptap，并落本地草稿。
- R7：Office AI 面板改为真实 Lightr Agent 会话：
  - 独立 connId
  - `acpService.connect(connId, 'lightr_agent')`
  - `sessionNew(connId, tmpSessionDirSync())`
  - 流式展示 agent_message_chunk
  - 发送前检查活动文档
- R8：浏览器 dev 不启动 Agent，面板显示桌面端提示。
- R9：`cargo check` / `pnpm build` 通过。

## Acceptance Criteria

- [ ] AC1：Office 窗口打开后，`office_doc_active` 返回当前文档。*（代码已接入；需桌面端实机）*
- [x] AC2：`lightr-office-mcp` 的 initialize / tools/list 正常。
- [ ] AC3：Lightr Agent 会话能看到 `lightr-office` 工具。*（注入逻辑已实现；需桌面端实机）*
- [ ] AC4：`office_get_document` 返回当前 Tiptap JSON。*（实现完成；需桌面端实机）*
- [ ] AC5：`office_apply_ops` 的 `replace_paragraph` 只改目标块。*（Rust 单测已写；测试运行器环境异常，需桌面端/单测环境验证）*
- [ ] AC6：ops 应用后 Office 窗口编辑器实时更新。*（事件链已实现；需桌面端实机）*
- [ ] AC7：AI 面板可发送 prompt，流式显示回复。*（实现完成；需桌面端 + provider/model）*
- [x] AC8：浏览器 dev 面板显示桌面端提示且发送禁用。
- [x] AC9：`cargo check` / `pnpm build` 通过。

## Out of Scope

- 多文档/多窗口管理。
- 选区读取（`office_get_selection`）。
- 表格/PPT 工具。
- 权限审批、撤销栈、协同。
- 高保真 docx/xlsx/pptx 引擎。
