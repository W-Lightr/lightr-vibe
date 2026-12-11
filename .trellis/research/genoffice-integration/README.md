# GenOffice 集成调研（AI 写作 / 表格 / PPT）

- **Query**: 能否把 https://github.com/genspark-ai/genoffice 集成到 lightr-vibe（Vue 3 + Tauri 2 桌面 AI 编程工作台），用于构建 AI 写作、电子表格、PPT 能力？当前仅调研，不改代码。
- **Scope**: mixed
- **Date**: 2026-12-10

## 一句话结论

**能，而且最合适的接法不是把 GenOffice 编辑器 UI 搬进 lightr-vibe，而是走它原生提供的 CLI / MCP 工具面**：lightr-vibe 已有成熟的 MCP 注册表、技能导入与 ACP `session/new.mcpServers` 注入机制，注册 `genoffice mcp`（stdio）或 HTTP MCP 后，内置/OpenCode/Claude Code/Codex agent 立刻能生成和编辑**真实的、字节保真**的 `.docx/.xlsx/.pptx`。视觉内联编辑是后续增量，不是 MVP 前置条件。

## 关键事实

- GenOffice: Apache-2.0（除空的 `ee/` 企业占位），TypeScript，13,988 stars，2026-12-10 仍活跃，最新 release v0.14.625。**核心卖点**：原始文件是真相源，只有改动块重写 OOXML，其他字节原样保留。
- 提供 **CLI**（`genoffice info/convert/create/docs read|apply/check/sheet */slides */render/merge/mcp`）+ **面向 agent 的 SKILL.md** + **三种 MCP**：stdio、App 内 HTTP（驱动可见 Word 标签页）、`genoffice mcp --http`（远程/容器，带上传/下载/token）。MCP 自带 guide 资源，无需 skill 也能用；README 演示了纯 MCP 38 次调用生成带搜索/配图/审查/渲染的 8 页演示文稿。
- **重要坑**：所有 engine 包都是 `private: true`、未发布 npm（`@genoffice/docx-engine`、`genoffice` npm 查无此包）。要用 engine 只能 vendor/clone TS 源码（Apache-2.0 允许，需带 LICENSE/NOTICE），社区项目 `mcp-genoffice` 就是 SHA-pinned clone + tsx 加载的先例。CLI 随 GenOffice 安装包分发（~170–220 MB），`render`/PDF 转换要启动隐藏 GenOffice 进程。
- lightr-vibe 侧:`src-tauri/src/mcp.rs` 的 `McpEntry` 已支持 stdio/http/sse + headers；`acp.rs:1798` 的 `mcp_servers_for()` 合并内置伴生 MCP 与用户 MCP 并注入会话；`skills.rs` 支持导入含 `SKILL.md` 的目录并软链给各引擎；已有三个 Rust 伴生 MCP bin（ask/browser/kb）可作模板。`workspace.ts` 的 tab kind 目前只有 session/file；xterm 终端是占位；`anydoc` 已能只读提取 Office→Markdown，但不能写回。

## 方案对比（摘要）

| 方案 | 成本 | 保真度 | 结论 |
|---|---|---|---|
| A 嵌入 GenOffice React/Electron UI | 极高（App.tsx 614KB、双运行时、React-in-Vue） | 最好 | 不推荐 |
| B CLI 作后端工具 | 中（需要 GenOffice 安装 + Node 运行时） | 最好 | 推荐做封装层 |
| **C MCP stdio/HTTP 接入** | **低（几天，现有设置 UI 即可）** | 最好 | **首选 MVP** |
| D 自建编辑器（Tiptap/SheetJS/pptxgenjs/docx） | 高（3 个编辑器 + 持续维护） | 差（Tiptap 官方警告 DOCX 往返非字节一致） | 不推荐作为主路径 |

## 推荐路线

1. **POC（1–2 天）**：本机装 GenOffice → 在 lightr-vibe MCP 设置里加 `genoffice mcp`（stdio）→ 技能设置导入 `skills/genoffice` → 用 OpenCode/Claude Code 生成 docx/xlsx(含公式)/pptx 验证。
2. **MVP（1–2 周）**：新增 Office 设置（launcher 探测、Allowed Roots、可选 HTTP+token）；仿 `lightr_ask_mcp.rs` 写 `lightr-office-mcp` 伴生 server，用固定 argv 调 CLI、解析 JSON envelope、返回产物卡片（带打开/下载）；接入 `mcp_servers_for()`。范围：AI 写作（docx 生成/读/补丁）、表格（JSON/CSV→xlsx 公式 + 单元格 ops + check）、PPT（outline→page spec→build→audit/render 分阶段）。不做内联 WYSIWYG。
3. **Phase 2（可选）**：加 `office` 标签类型、渲染预览；纯 Markdown/HTML→docx 可用 Tiptap 轻量编辑；或启用 GenOffice App 内 HTTP MCP 驱动可见编辑器标签页。
4. **Phase 3（仅必要时）**：vendor `docx-engine`/`pptx-engine`/`xlsx-gateway`/`pipelines` TS 源码 + Node sidecar，去掉外部 App 依赖。

## 风险 / 待确认

- 风险：CLI 依赖 GenOffice 安装包（不可 npm 安装）；renderer 相关命令需隐藏 App（Linux 需 xvfb）；Goose ACP 的 MCP 客户端曾有协议兼容问题；82KB SKILL.md 吃上下文（用 `--compact-schemas`/精简技能）；MCP 工具可读写文件——必须限定 `GENOFFICE_ALLOWED_ROOTS` 且 HTTP 非 loopback 必加 token；商标不可沿用 "GenOffice/Genspark"；repo 快照式更新需 pin commit 并做往返回归。
- 待用户确认：①"在线"是云端 SaaS 还是桌面联网 AI？②是否需要应用内**可视化编辑**，还是"AI 生成 + 外部打开"即可？③用户是否愿意安装 GenOffice，还是要求内置运行时？④优先格式（Word/Excel/PPT/PDF）？⑤必须支持哪些 agent 引擎？⑥中文排版保真是否硬性？⑦是否禁止 search/image/media 云命令？

## 验收标准（建议 MVP）

- 在 lightr-vibe 对话中通过 MCP 工具生成合法 docx/xlsx（公式可用）/pptx，文件落在项目工作区；
- 生成文件在 Microsoft Office/LibreOffice 打开无修复提示；fixture 往返校验未改动字节一致；
- MCP 条目与技能可在现有设置 UI 中配置/导入；所有写操作限定在允许根目录；无任意 shell 命令暴露；有审计日志；
- 至少 OpenCode + Claude Code 引擎可用，其他引擎限制有文档说明。

## 详细文件

- `genoffice-deep-dive.md` — 仓库结构、包/引擎、CLI、MCP、许可证、技术栈细节
- `lightr-vibe-integration-points.md` — 本地项目 MCP/技能/ACP/Tauri/tab/终端接入点（含 file:line）
- `integration-options.md` — 四方案完整对比、分阶段计划、风险、开放问题、验收标准

## Caveats

- 仅静态调研，未实际执行 CLI/MCP（需后续 POC）；Context7 工具不可用，库事实来自上游文档/Web 搜索。
