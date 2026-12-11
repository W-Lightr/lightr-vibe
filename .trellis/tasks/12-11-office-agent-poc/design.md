# Design — Lightr Agent Office 工具链 POC

## 架构

```text
Office 窗口 (Vue)
  ├─ WordEditor: Tiptap JSON
  │    ├─ onCreate / persistDraft → office_doc_register / office_doc_update
  │    └─ listen office://document → setContent
  └─ OfficeAiPanel
       └─ useOfficeAgent
            ├─ acpService.connect(connId, 'lightr_agent')
            ├─ acpService.sessionNew(connId, tmpSessionDirSync())
            └─ acpService.prompt(...)

Rust 主进程
  ├─ office.rs
  │    ├─ 文档注册表 DOCS / ACTIVE_DOC
  │    ├─ apply_ops（Tiptap JSON）
  │    ├─ office_doc_register/update/active/apply_ops commands
  │    └─ office::call_tool（MCP result）
  ├─ companion_bridge
  │    └─ CompanionKind::Office → office::call_tool
  └─ acp.rs
       └─ mcp_servers_for()
            └─ has_active_document() && engine == LightrAgent
                 → builtin_office_server()

lightr-office-mcp (Rust std-only)
  └─ MCP stdio ↔ loopback socket（office_get_document / office_apply_ops）
```

## 文件职责

| 文件 | 职责 |
|---|---|
| `src-tauri/src/office.rs` | 文档注册表、ops 应用、MCP tool 实现、Tauri commands |
| `src-tauri/src/bin/lightr_office_mcp.rs` | 伴生 stdio MCP server |
| `src-tauri/src/acp/companion_bridge.rs` | Office kind / token / 路由 |
| `src-tauri/src/acp.rs` | `builtin_office_server` + 条件注入 |
| `src-tauri/src/lib.rs` | 注册 office 模块与命令 |
| `src-tauri/Cargo.toml` | 新增 `lightr-office-mcp` bin |
| `scripts/prepare-tauri-build.mjs` / `tauri-dev.bat` | 构建伴生 bin |
| `src/services/officeService.ts` | 前端注册/更新/监听桥 |
| `src/composables/useOfficeAgent.ts` | Office 专用 ACP 会话 |
| `src/views/office/components/WordEditor.vue` | 注册文档 + 接收 Agent 快照 |
| `src/views/office/components/OfficeAiPanel.vue` | 真实对话面板 |

## Ops 契约

```ts
type OfficeDocOp =
  | { op: 'set_title'; title: string }
  | { op: 'replace_document'; content: JSONContent }
  | { op: 'append_paragraph'; text: string; level?: 1|2|3 }
  | { op: 'insert_paragraph'; index?: number; text: string; level?: 1|2|3 }
  | { op: 'replace_paragraph'; index: number; text: string; level?: 1|2|3 }
  | { op: 'replace_text'; find: string; replace: string; all?: boolean }
```

- `replace_paragraph` 只替换顶层 `content[index]`，保留其他块。
- `insert_paragraph` 默认追加到末尾；index 越界时 clamp。
- `replace_text` 递归遍历 `text` 节点；`all=false` 只替换第一处。
- 不合法 op / 越界 / 未找到文本返回错误，文档不变。
- 成功后更新 `updatedAt`，写回注册表并 emit `office://document`。

## 安全边界

- companion bridge 使用 `(connId, Office)` 一次性 token；错误 token 拒绝。
- MCP 只暴露文档读写，不暴露任意 shell/文件路径。
- 只操作 `ACTIVE_DOC` 指向的当前文档；无活动文档返回错误。
- 前端只通过 service 调 invoke/listen，不散落 Tauri 调用。

## 关键取舍

1. **独立 ACP 会话**：Office 窗口不依赖主窗口 session store，避免双 WebView 写同一份会话数据。
2. **固定 docId**：POC 单窗口单文档，`office-window-doc` 足够；多文档后续再扩展。
3. **结构化 ops 而非整篇 HTML**：保留块级定位能力，为后续 AI 编辑打基础。
4. **事件回写**：Rust 是文档状态源；Office 窗口收到快照后 `setContent(..., { emitUpdate: false })`，避免循环保存。
5. **不接 GenOffice**：本阶段验证 Lightr Agent 工具链，不引入外部安装依赖。

## 风险与缓解

- goose-acp MCP 客户端兼容性：需实机验证 tools/list / tools/call；MCP server 已通过 stdio 握手测试。
- 编辑冲突：Agent 应用 ops 时若用户正在输入，可能覆盖未保存内容；POC 接受，后续加锁/合并。
- 大文档上下文：`office_get_document` 返回全文；后续增加 range/摘要工具。
- 会话失败：Lightr Agent 未配置 provider/model 时面板显示错误，不崩溃。
