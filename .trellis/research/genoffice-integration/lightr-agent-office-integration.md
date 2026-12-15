# 决策：Office Agent 统一使用内置 Lightr Agent

- Date: 2026-12-11
- Decision: Office 写作/表格/PPT 的 Agent 入口统一使用内置 `Lightr Agent`（wire 名 `lightr_agent`），不要求用户切换 OpenCode / Claude Code / Codex。

## 1. Lightr Agent 的实际形态

Lightr Agent 不是纯 Rust 内置工具循环，而是：

```text
lightr-vibe
  → 启动随安装包分发的 goose-acp 二进制
  → ACP 协议通信
  → goose 内部 Agent 循环
      ├─ provider / model（用户在 Lightr Agent 设置里配置）
      ├─ skills（从 lightr-vibe 技能目录同步）
      └─ MCP servers（由 lightr-vibe 注入）
```

相关代码：

- `src-tauri/src/agent_type.rs`：`AgentType::LightrAgent`，wire 名 `lightr_agent`
- `src-tauri/src/engine.rs`：`LIGHTR_AGENT_META`，`EngineEnvProfile::LightrAgent`
- `src-tauri/src/lightr_agent.rs`：provider/model 注入、skills 同步、运行时配置
- `src-tauri/src/acp.rs`：`mcp_servers_for()` 把 MCP 注入 `session/new`

## 2. Lightr Agent 已有能力

### Skills

- 用户可见目录：`~/.lightr-vibe/lightr-vibe/skills/`
- `lightr_agent.rs::apply_env()` 会：
  - `reconcile_at(Some(AgentType::LightrAgent))`
  - 把技能链接/复制到 goose 扫描的 `<GOOSE_PATH_ROOT>/config/skills`
- 因此导入 `genoffice/SKILL.md` 并分配给 `lightr_agent` 后，Lightr Agent 能看到它。

### MCP

- `src-tauri/src/acp.rs::mcp_servers_for()`：
  - 内置 `lightr-ask`
  - 内置 `lightr-browser`（工具组开启时）
  - 内置 `lightr-kb`（知识库只读工具）
  - 用户 MCP：`mcp::servers_for_engine(engine)`
- 用户 MCP 可分配到 `lightr_agent`。
- 因此注册 `genoffice mcp` 并 assign 给 `lightr_agent`，即可让 Lightr Agent 调用 Office 工具。

### Provider / Model

- 仍使用 Lightr Agent 设置里的 provider / apiKey / baseUrl / model。
- 不需要引入 GenOffice 的 AI provider。
- 文档处理本地完成；只有 GenOffice 的 search/image/media 会走外部 provider（可选禁用）。

## 3. 推荐接入方式

### 方案 A：先注册 GenOffice MCP（最快）

```text
Settings → MCP
  → 新增 stdio server: genoffice mcp
  → assign: lightr_agent
Settings → Skills
  → 导入 genoffice/SKILL.md
  → assign: lightr_agent
```

效果：

```text
用户在 Office 页签对话
  → Lightr Agent (goose)
  → 调用 genoffice MCP 工具
  → 生成/修改磁盘上的 .docx/.xlsx/.pptx
  → UI 预览
```

优点：几乎零代码。
缺点：
- 需要本机安装 GenOffice（或能定位 CLI）
- 主要是文件级操作，编辑器实时联动需要额外桥接

### 方案 B：内置 `lightr-office` 伴生 MCP（推荐产品化）

参考现有：

- `src-tauri/src/bin/lightr_ask_mcp.rs`
- `src-tauri/src/bin/lightr_browser_mcp.rs`
- `src-tauri/src/bin/lightr_kb_mcp.rs`

新增：

```text
src-tauri/src/bin/lightr_office_mcp.rs
```

职责：

- 作为 stdio MCP server 暴露精简 Office 工具
- 通过 loopback TCP + per-conn token 转发到主进程
- 主进程调用：
  - GenOffice CLI / MCP
  - 或自研文档引擎
  - 或当前打开的编辑器文档模型

然后在 `acp.rs` 增加：

```rust
builtin_office_server(app, conn_id)
```

并加入 `mcp_servers_for()` 的 builtins 列表。

优点：
- 用户无需手动配置 MCP
- 工具面可裁剪，避免 29+ 工具全部暴露
- 可以做“编辑器实时联动”
- 可以做路径白名单、超时、审计

### 方案 C：编辑器级工具（最终形态）

如果软件内可视化编辑器是核心：

```text
Lightr Agent
  → lightr-office MCP
  → 主进程
  → 当前打开文档的文档模型
  → 可视化编辑器实时更新
```

工具示例：

- `office_get_document`
- `office_get_selection`
- `office_apply_ops`
- `office_insert_content`
- `office_set_format`
- `office_create_chart`
- `office_render_preview`
- `office_check`
- `office_save`

这类工具直接操作编辑器状态，而不是只改磁盘文件。

## 4. 建议的工具面（MVP）

不要一上来暴露 GenOffice 全部工具。建议先做 8–10 个：

| 工具 | 作用 |
|---|---|
| `office_create_docx` | Markdown/HTML → docx |
| `office_read_docx` | 读取 block / 范围 |
| `office_apply_docx` | 应用 block ops |
| `office_create_xlsx` | JSON/CSV → xlsx |
| `office_read_sheet` | 读取 sheet / range |
| `office_apply_sheet` | 应用 cell/format/chart ops |
| `office_create_pptx` | 生成 deck |
| `office_apply_slides` | 修改 slide/element |
| `office_check` | 文档校验 |
| `office_render` | 生成 PNG 预览 |

PPT 的 staged flow 可以后续再加：

- `deck_start`
- `deck_page`
- `deck_build`
- `deck_replace`

## 5. 需要 POC 验证的点

1. **goose-acp 的 MCP 客户端兼容性**
   - 历史 journal 记录过 goose MCP `server/discover` 协议兼容问题。
   - 必须验证 Lightr Agent 能正常发现并调用 `genoffice mcp`。
2. **工具返回体积**
   - `docs read --full` / `sheet read` 可能很大。
   - 用 `--range` / `--max-rows` / `--stats` / `--compact-schemas` 控制。
3. **Skill 上下文**
   - GenOffice SKILL.md 约 82 KB，需评估对 Lightr Agent 上下文的影响。
   - 可裁剪一份 `lightr-office` 专用 skill。
4. **编辑器联动**
   - 文件级 MCP 只能改磁盘；编辑器实时更新需要方案 B/C 的桥接。
5. **安全**
   - `GENOFFICE_ALLOWED_ROOTS` 限定工作区
   - companion 使用固定 argv
   - 权限卡确认写操作
   - 审计日志

## 6. 结论

- **Agent 入口统一为 Lightr Agent**。
- **短期**：注册 `genoffice mcp` + 导入 skill，快速验证。
- **产品化**：新增 `lightr-office` 伴生 MCP，把 Office 工具内置，不要求用户配置。
- **最终形态**：`lightr-office` 直接操作可视化编辑器的文档模型，实现“对话即编辑、界面实时更新”。
