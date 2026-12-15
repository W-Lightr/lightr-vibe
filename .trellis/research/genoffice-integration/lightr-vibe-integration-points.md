# Research: lightr-vibe local integration points for an "AI Office" capability

- **Query**: Map existing MCP/skill/agent/Tauri/tab/terminal/settings infrastructure in lightr-vibe relevant to integrating GenOffice.
- **Scope**: internal (local repo inspection)
- **Date**: 2026-12-10

## Findings

### Files Found

| File Path | Description |
|---|---|
| `src-tauri/src/mcp.rs` | User MCP registry (`mcp.json`), `McpEntry` (stdio/http/sse, command/args/env/url/headers, enabled, agents), `servers_for_engine()` injection |
| `src-tauri/src/acp.rs` | `merge_mcp_servers()` (builtins first, dedupe by name), `mcp_servers_for()` / `mcp_servers_for_knowledge()`, `session/new` / `session/load` injection |
| `src-tauri/src/bin/lightr_ask_mcp.rs`, `lightr_browser_mcp.rs`, `lightr_kb_mcp.rs` | Three existing companion stdio MCP servers (Rust bins, talk to main process over loopback TCP + per-conn token) — proven pattern for a new "office" companion |
| `src-tauri/src/skills.rs` | Skill registry (`skills.json`), source dir `<namespace>/skills/<dir>/SKILL.md`, symlink distribution to engine skill dirs (links.rs) |
| `src-tauri/src/lightr_agent.rs` | Built-in Lightr agent; `lightr_agent_skills_dir()` at line 783 |
| `src-tauri/src/lib.rs` | Tauri `invoke_handler` at line 93; `tauri_plugin_shell::init()` at line 89; MCP commands registered lines 123–128 |
| `src-tauri/src/agent.rs`, `engine.rs`, `worktree.rs`, `acp.rs` | `std::process::Command` spawn sites (lines 202, 376, 244, 314 etc.) |
| `src-tauri/src/knowledge/extract.rs` | Already uses **`anydoc` 0.2.5** for Office/OpenDocument/RTF/EPUB/CSV → Markdown (`extract_with_anydoc`, line 95) |
| `src-tauri/tauri.conf.json` | `externalBin: ["binaries/goose-acp"]`, CSP null, bundle targets all |
| `src-tauri/capabilities/default.json` | Main window permissions: core:default, create-webview-window, opener, shell:allow-kill, shell:allow-stdin-write, dialog:allow-open (no broad shell execute) |
| `src/stores/workspace.ts` | Pinia workspace store: `tabs: OpenTab[]` with kinds `session` / `file`, `openFile()`, `openSession()`, dirty tracking; natural place for a new `office` tab kind |
| `src/views/coding/components/FileEditorView.vue` | Monaco-based file editor tab |
| `src/views/coding/components/SessionTabs.vue` | Tab bar renderer |
| `src/views/coding/components/TerminalPanel.vue` | xterm.js terminal is a **placeholder** (line 27: "后续通过 tauri-plugin-shell sidecar 接入真实 shell") — no real PTY yet |
| `src/views/settings/components/McpImportDialog.vue`, `SkillsManageView.vue` | Existing settings UI for MCP/skill management |
| `src/utils/mcpJson.ts` | Converts registry record → standard `{mcpServers: {...}}` JSON |
| `package.json` | Vue 3.5 / Pinia 4 / vue-router 5 / naive-ui / Tailwind 4 / Monaco / xterm / marked / splitpanes / @tauri-apps/api 2 — **no docx/xlsx/pptx/Tiptap/Univer/SheetJS dependency** |

### MCP integration details

- `McpEntry` (`src-tauri/src/mcp.rs:48-76`) supports exactly the shapes GenOffice MCP needs:
  - stdio: `{name, type:"stdio", command, args, env}` → `genoffice mcp` (or bundled CLI path)
  - http: `{name, type:"http", url, headers}` → `genoffice mcp --http ...` with Bearer token in headers
- Validators reject names starting `lightr-` (reserved) and duplicate names; user entries are filtered per `agents` list.
- `mcp_servers_for()` (`acp.rs:1798-1815`) composes builtins (ask/browser/kb) + user MCP and injects into ACP `session/new`/`session/load` for all engines. `merge_mcp_servers()` is name-deduped, builtins first.
- **Conclusion**: registering GenOffice's stdio or HTTP MCP via the existing settings UI is a near-zero-code integration path — it will immediately give OpenCode/Claude Code/Codex/Goose agents the ability to create/edit real Office files, subject to each engine's MCP client support (journal notes goose-acp MCP client had discover-protocol compatibility issues).

### Skill integration details

- GenOffice ships a ready `SKILL.md` (82 KB). lightr-vibe already has a full skill import flow (`skills.rs:545+` accepts a directory with SKILL.md, copies into `<namespace>/skills/<dir>/`, symlinks to each engine's discovery dir).
- `npx skills add genspark-ai/genoffice` is the upstream install path; local import of the `skills/genoffice` folder works with existing UI.
- Caveat: the skill hardcodes `genoffice` CLI lookup (`~/.genoffice/launcher`, standard install paths). If only a standalone CLI binary is bundled (no GenOffice app install), the skill's launcher discovery and renderer-dependent commands will fail — a local wrapper script/symlink named `genoffice` would be needed.

### Agent/tool architecture

- Built-in Lightr agent lives in `src-tauri/src/lightr_agent.rs`; skills dir exposed via `lightr_agent_skills_dir()` (line 783). No generic "tool plugin registry" found for the built-in agent — tools appear ACP/MCP-driven and engine-provided.
- The three companion MCP bins are a strong precedent: new Rust stdio MCP server with custom tools can bridge into main process (loopback TCP + token + connId). A `lightr-office-mcp` companion could expose curated docx/xlsx/pptx tools and call a Rust/TS engine, avoiding Node/Electron dependency.

### Tauri / process / filesystem

- `externalBin` currently only goose-acp; adding a new companion bin requires adding `[[bin]]` in Cargo.toml and `externalBin` in tauri.conf.json (same pattern as ask/browser/kb bins which are auto-discovered next to current_exe or resource_dir — see `kb_bin_path()` at `acp.rs:1818`).
- Capabilities are restrictive: no `shell:allow-execute` for the frontend; spawning happens Rust-side via `std::process::Command` (user-controlled commands are only through MCP registry). CSP is null (no restriction).
- `dialog:allow-open` exists; no broad fs allowlist in capabilities (Rust commands can still read/write files).
- Terminal is placeholder-only — do not rely on user-facing shell to run `genoffice` CLI; agent-side MCP or Rust-side Command spawning is the realistic path.

### Tabs / UX

- `OpenTab` kinds are `session` and `file` (`src/stores/workspace.ts:54-90`). Adding an `office` kind (with file path + engine type) is straightforward: new tab kind in types, new case in tab renderer, new Vue component. `splitpanes` and Monaco exist; Tiptap/Univer/SheetJS do not.
- The browser tab store (`src/stores/browser.ts`) is a separate precedent for a non-file tab type (activeTabId, tabs, open/close).

### Settings / secrets

- MCP and skill registries live under `~/.lightr-vibe/lightr-vibe/` (`engine::app_namespace_dir()`); API keys/providers managed in settings views (AgentManageView etc.). An "Office" settings pane can reuse these patterns.

## Caveats / Not Found

- No existing Office editor dependency of any kind in package.json/Cargo.toml except read-only extraction via `anydoc`.
- `anydoc` is **read-only → Markdown** (knowledge ingestion), not an editor/writer; cannot satisfy edit/save requirements.
- Goose ACP MCP client compatibility issue recorded in journal (2025-07-28 protocol `server/discover`) — verify per-engine before promising MCP-driven Office tools work in all engines.
- No real PTY/terminal; CLI-as-shell-tool UX is not currently available to users directly.
