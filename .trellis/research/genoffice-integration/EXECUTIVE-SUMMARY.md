# GenOffice Integration — Executive Summary (main-session synthesis)

> Status: research only. No source code changed, no Trellis task created.
> Detailed technical research is being produced separately by `trellis-research` in this directory.
> Verified on 2026-12-10 against the public GitHub repository and the local `lightr-vibe` tree.

## 1. TL;DR

**结论：可以集成，而且应该集成 —— 但以「工具化集成」为主，不要整体移植 GenOffice 的 Electron/React 编辑器 UI。**

推荐路线（按优先级）：

1. **MCP 工具化（首选 MVP）**：把 `genoffice mcp`（stdio）注册为 lightr-vibe 的内置/用户 MCP，让现有四类 Agent（Lightr / OpenCode / Claude Code / Codex）直接调用 `create_docx` / `create_xlsx` / `create_pptx` / `docs_apply` / `sheet_apply` / `slides_apply` / `render` / `convert` 等工具。
2. **Skill 注入（配套）**：把 GenOffice 自带的 `skills/genoffice/SKILL.md` 导入 lightr-vibe 的 Skills 源目录并分配给四个引擎，让 Agent 知道「何时用、怎么用、如何自检」（先 read → 再 apply → 再 check/render）。
3. **轻量文件预览（自建 UI）**：新增 `office` 页签/工作区，复用现有 Monaco / MarkdownContent 与知识库的 Office→文本抽取能力，展示生成结果的文本/表格与渲染 PNG；不重写完整 Office 编辑器。
4. **可选进阶**：若后续需要「在可视化编辑器中实时协作编辑」，再评估 GenOffice app 自带的本地 HTTP MCP（`127.0.0.1:3093/mcp`）或自研 Tauri 侧编辑器。

一句话：**让 Agent 负责「写什么」，让 GenOffice 负责「怎么落成真正的 .docx/.xlsx/.pptx」，lightr-vibe 负责「对话、审批、预览、版本」。**

## 2. Verified facts about GenOffice

| Item | Value |
|---|---|
| Repo | `genspark-ai/genoffice` (public, active; pushed 2026-12-10) |
| License | **Apache-2.0** (copyright 2026 Mainfunc, Inc.) — commercial use / modification allowed; must keep LICENSE + NOTICE + attribution in derived distributions |
| Caveat | `ee/` directory reserved for future enterprise modules under a **separate license** — do not copy from it |
| Popularity | ~13,987 stars, ~1,914 forks (as of 2026-12-10) |
| Latest release | `v0.14.625` (2026-12-09), signed macOS/Windows installers; ~170–220 MB per platform |
| Tech | 7 Electron apps (docs/sheets/slides/pdf/markdown/html/shell) + pure-TS packages + Rust xlsx sidecar; Docs uses Tiptap |
| Core promise | Native `.docx`/`.xlsx`/`.pptx`, byte-preserving patches — untouched parts survive round-trip |
| AI | BYOK / Genspark login; **no model call inside CLI/MCP** — the calling agent does the thinking |
| CLI | Headless `info / convert / create / docs / sheet / slides / render / guide / search / image / media / merge / mcp` |
| MCP | 29+ tools over stdio (`genoffice mcp`), Streamable HTTP (`genoffice mcp --http`), plus in-app HTTP server for visible editor tabs |
| Agent skill | Bundled `skills/genoffice/SKILL.md` (v2.75.0, CLI >= 0.9.0), installable into Claude Code / Codex / OpenCode / Cursor / etc. |
| Output contract | Single JSON envelope `{status, command, summary, output_path?, warnings?, detail?}` or `{status:"error", code, error, message, suggestion?, detail?}`; stable snake_case error codes |

Important capability notes:
- Word: `docs read` (blocks/comments/revisions/headers/properties), `docs apply` (ops, restricted HTML, images/charts/comments/tracked changes), `docs check`, `docs compare` (redline).
- Sheets: `create --type xlsx --from csv|json` (`"=..."` cells stay live formulas), `sheet read/apply/check`, workbook DSL (formats, charts, tables, filters, conditional formats, validation, notes, panes), pivot add supported; some editor-only ops refused headless.
- Slides: staged deck pipeline `guide slides design` → `style.json` + `outline.json` → `slides check` per page → `create --type pptx --spec` → `slides render --grid` → `slides audit`; plus `slides read/apply/replace` for editing existing decks.
- Visual QA: `render` produces PNG per page/element; `slides audit` flags overflow/overlap/distortion with suggested fix ops.
- Templates: `merge <template> --data values.json` fills `{{key}}` in docx/pptx/xlsx.
- Security: `GENOFFICE_ALLOWED_ROOTS` confines file access; audit log at `~/.genoffice/cli-audit.jsonl`.

## 3. Integration options compared

| Option | Fit with lightr-vibe | Cost | Fidelity | Online/server feasibility | Verdict |
|---|---|---|---|---|---|
| **A. Embed GenOffice UI/packages into Vue+Tauri** | Poor — React/Electron app, 7 workspaces, Rust sidecar, ~200 MB runtime | Very high | Excellent | Hard (desktop-first) | Not recommended |
| **B. Call `genoffice` CLI as agent tool** | Good — agent tool calling already first-class | Low-medium | Excellent | Needs installed binary + sandbox | Good fallback / direct scripting |
| **C. Register `genoffice mcp` as MCP server** | **Excellent** — native MCP store, per-engine injection, session/new wiring already exists | **Low** | Excellent | stdio local or HTTP for remote | **Recommended primary** |
| **D. Build own editor with Tiptap + docx + SheetJS + PptxGenJS** | Medium — full control, Vue-native | High | Medium (byte-preserving fidelity is hard) | Good (pure web) | Only for bespoke UX later |

Why C wins: `src-tauri/src/mcp.rs` already models stdio/http/sse servers with per-engine assignment; `src-tauri/src/acp.rs::mcp_servers_for()` composes built-in + user servers into `session/new`; no new protocol plumbing is needed. The GenOffice skill then supplies the workflow knowledge the MCP tool schemas don't carry.

## 4. Concrete local integration points (from repo exploration)

- **MCP registry**: `src-tauri/src/mcp.rs` — `McpRegistry`, `mcp_create/mcp_update/mcp_assign`, `to_acp_server()`, `servers_for_engine_at()`. Note reserved name rule: user entries cannot start with `lightr-`.
- **Built-in MCP injection**: `src-tauri/src/acp.rs:1613-1890` — `builtin_ask_server` / `builtin_browser_server` / `builtin_kb_server` pattern; `merge_mcp_servers()`; `mcp_servers_for()`.
- **Frontend MCP service/store**: `src/services/mcpService.ts`, `src/stores/mcp.ts`, `src/views/settings/components/McpManageView.vue`, `src/utils/mcpImport.ts`.
- **Skills**: `src-tauri/src/skills.rs` (`create_skill`, `import_skill`, `reconcile_targets`, `engine_targets`), `src/services/skillsService.ts`, `src/stores/skills.ts`; source dir `~/.lightr-vibe/lightr-vibe/skills/<name>/SKILL.md`; auto-discovery via `list_skills`.
- **Companion binary pattern**: `src-tauri/Cargo.toml` (`lightr-ask-mcp`, `lightr-browser-mcp`, `lightr-kb-mcp`), `src-tauri/src/acp/companion_bridge.rs`, `src-tauri/src/bin/*.rs`, `scripts/prepare-tauri-build.mjs`. External binary pattern: `tauri.conf.json` `externalBin`, `scripts/ensure-goose-acp.mjs`, `src-tauri/src/engine.rs::resolve_bundled`.
- **Tabs/panels**: `src/types/session.ts` (`OpenTab`), `src/stores/workspace.ts` (`openFile/openSession/closeTab`), `src/views/coding/CodingWorkspace.vue` (tab-kind switch), `src/views/coding/components/SessionTabs.vue`, `src/router/index.ts`, `src/layouts/WorkspaceShell.vue`.
- **Reusable preview**: `src/views/coding/components/FileEditorView.vue` (Monaco + dirty tracking), `src/views/coding/components/MarkdownContent.vue` (`marked.parse`), `src/views/knowledge/components/FileTypeIcon.vue` (already maps WORD/SHEET/SLIDES extensions), `src-tauri/src/knowledge/extract.rs` + `ingest.rs` + `lightr-kb-mcp` (Office→Markdown extraction via `kb_read_source`).
- **Large-view lazy loading**: `src/views/coding/lazyWorkspace.ts`.

## 5. Recommended MVP architecture

```text
User (chat)
  → lightr-vibe Agent (Lightr/OpenCode/Claude Code/Codex)
      → Skill: genoffice (workflow: read → plan → apply → check → render)
      → MCP: genoffice (stdio, auto-registered + assigned to all engines)
          → GenOffice CLI/MCP engines (local, headless)
              → output .docx/.xlsx/.pptx (+ rendered PNG previews)
  → lightr-vibe UI: "Office" tab opens file + preview (text/table/PNG)
  → user approves / asks for edits; versions kept by file copies or diff
```

MVP scope (phased):

1. **Phase 0 — environment**: decide distribution of the binary (see Open Questions). Verify `genoffice --version` / `capabilities --json`.
2. **Phase 1 — writing (docx)**: `create --type docx --from <markdown>` for new docs; `docs read` → `docs apply` → `docs check` for edits; render PNG preview. This is the simplest end-to-end demo.
3. **Phase 2 — spreadsheet (xlsx)**: `create --type xlsx --from table.json` with live formulas; `sheet read/apply/check`; preview as HTML table from `sheet read --json`.
4. **Phase 3 — PPT (pptx)**: short decks via one `create_pptx` call (ops); designed decks via staged flow (`deck_start`/`deck_page`/`deck_build`/`slides audit`/`slides render`) — this is where the Skill matters most.
5. **Phase 4 — UI polish**: Office tab, file-type icons, render previews, rollback (keep original + revisions), optional `genoffice open` handoff to the desktop app.

Suggested acceptance criteria for MVP:
- From a single chat prompt, agent creates a real `.docx` / `.xlsx` / `.pptx` in the project folder (no Markdown approximation).
- Output opens correctly in Word/Excel/PowerPoint; `docs check`/`sheet check`/`slides audit` return no blocking issues.
- Agent can modify an existing file and report exactly which blocks/cells/slides changed.
- UI shows a preview (render PNG or structured read) and the path to the generated file.
- No document content leaves the machine except via the agent's own model provider (GenOffice search/image/media are opt-in).

## 6. Risks and mitigations

| Risk | Detail | Mitigation |
|---|---|---|
| Binary distribution | GenOffice CLI ships inside a ~170 MB desktop app; not a small npm package | Treat as optional dependency: detect installed app / `~/.genoffice/launcher`, or download pinned CLI bundle in `ensure-genoffice.mjs`; degrade gracefully with clear setup instructions |
| Version drift | Skill v2.75.0 expects CLI >= 0.9.0; app releases frequent | Pin/sweep version, run `capabilities --json`, surface version mismatch in settings |
| Headless limits | PDF export / some slides ops need the GUI renderer; editor-session ops refused headless | Avoid those ops in MVP; use `render`/`convert` where available; document limits |
| Security | Agent can read/write arbitrary files via MCP | Use `GENOFFICE_ALLOWED_ROOTS`, lightr-vibe permission cards, keep `lightr-` reserved namespace for built-ins |
| "Online" requirement | User said "在线 agent"; GenOffice core is local-first | Clarify desired deployment: local desktop (easy, recommended) vs. server-side (needs `genoffice mcp --http`, file upload, sandbox, token) |
| License compliance | Apache-2.0 redistribution | Keep LICENSE/NOTICE, note modifications; do not copy `ee/` |
| Large context | MCP tools carry rich op schemas | Use `genoffice mcp --compact-schemas` / `GENOFFICE_MCP_COMPACT_SCHEMAS=1` when model context is tight |

## 7. Open questions to confirm with the user

1. **Deployment target**: local desktop app (Tauri) only, or also a server-side web service? "在线 agent" could mean browser-based multi-user.
2. **Editor depth**: is "编辑" enough as *agent-driven generation + preview + re-edit via chat*, or do you require a WYSIWYG cell/slide editor inside lightr-vibe?
3. **Dependency policy**: OK to require users to install GenOffice desktop app (or bundle its CLI), or must we be self-contained with npm libraries?
4. **Model/keys**: reuse lightr-vibe's existing agent model config, or GenOffice's own BYOK providers?
5. **Scope priority**: which of writing / spreadsheet / PPT is the must-have first demo?

## 8. Key sources

- GitHub repo + API: https://github.com/genspark-ai/genoffice , https://api.github.com/repos/genspark-ai/genoffice
- README: https://raw.githubusercontent.com/genspark-ai/genoffice/main/README.md
- CONTRIBUTING (engine packages): https://raw.githubusercontent.com/genspark-ai/genoffice/main/CONTRIBUTING.md
- CLI reference: https://raw.githubusercontent.com/genspark-ai/genoffice/main/packages/cli/README.md
- Agent skill: https://raw.githubusercontent.com/genspark-ai/genoffice/main/skills/genoffice/SKILL.md
- LICENSE / NOTICE: https://raw.githubusercontent.com/genspark-ai/genoffice/main/LICENSE
- Latest release: https://api.github.com/repos/genspark-ai/genoffice/releases/latest
- Context7 docs checked: Tiptap, docx, PptxGenJS, SheetJS (alternative libraries).
