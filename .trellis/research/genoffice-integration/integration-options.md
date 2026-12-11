# Research: Integration options comparison (A/B/C/D) and alternative libraries

- **Query**: Compare embedding GenOffice UI/packages (A), CLI backend (B), MCP HTTP/stdio wrapper (C), own editor with libraries (D) for lightr-vibe.
- **Scope**: mixed (external docs + local repo)
- **Date**: 2026-12-10

## Findings

### Option matrix

| Criterion | A: Embed GenOffice Electron UI/packages | B: GenOffice CLI as backend tool | C: GenOffice MCP (stdio/HTTP) wrapper | D: Build own editor with libraries |
|---|---|---|---|---|
| **What it means** | Vendor React/Tiptap/Univer/Konva apps into Vue app (iframe/child webview or port components); or vendor pure TS engine packages | Bundle/install GenOffice app + call `genoffice` CLI via Rust `Command` or expose as agent tool | Register `genoffice mcp` stdio or `genoffice mcp --http` in existing MCP registry; optionally build companion wrapper | Tiptap (Docs), SheetJS/Univer/Handsontable (Sheets), pptxgenjs + Konva (Slides), docx/jszip (generation) |
| **Feasibility** | Low: 8 Electron apps with huge monolithic React files (App.tsx 614 KB, docs-main.ts 504 KB), Electron main/preload IPC; React-in-Vue requires child webview/iframe; packages private + TS source only | Medium-high: CLI exists, JSON envelope, embeddable `runCli()`, atomic ops; but needs GenOffice app installed for renderer-dependent ops, Node runtime packaged (~170 MB), no terminal UI currently | **Highest**: existing MCP settings registry accepts stdio/http entries; skill import flow ready; no frontend code changes; agent immediately gains tools | High for generation, medium-high for editing UI; lowest fidelity for round-trip |
| **License** | Apache-2.0 OK with NOTICE/attribution; rebrand; `ee/` excluded; third-party notices | Same; redistributing GenOffice binaries triggers notices/trademark rules | Same; MCP server just calls CLI; no code redistribution if app installed by user | Mixed: Tiptap Pro features paid, SheetJS community limitations, Univer Apache-2.0, pptxgenjs MIT, docx MIT |
| **Engineering cost** | Very high (weeks-months): framework bridge, IPC, theming, build, packaging two Electron/Tauri runtimes | Medium: launcher resolution, temp files, JSON parsing, error mapping, dependency on external app install; companion Rust tool possible | **Low (days)**: add MCP entry via UI, import skill, configure allowed roots; optionally build a thin companion for curated tools | High (weeks): 3 editors + OOXML fidelity + AI integration + tests |
| **Online vs local** | Local-first; AI needs keys/network | Local-first; cloud only for search/image/media | Same as CLI; HTTP mode enables remote/container; local app HTTP server drives visible editor tab | Local; AI needs provider |
| **Security** | Two runtimes, large attack surface; Tauri CSP null already; GenOffice analytics optional | `GENOFFICE_ALLOWED_ROOTS`, audit log; CLI refuses GUI-open files; child process needs path allowlist | Token for non-loopback HTTP; scratch dirs; MCP tool exposure to all assigned engines; path policy | Only chosen libs; no external process; smallest surface if kept in-process |
| **UX** | Native office editing in your app (best if it worked), but heavy and hard to theme consistently | Headless generation + "open in GenOffice" handoff; acceptable for AI creation, poor for inline editing | Agent-driven document creation/editing in chat; no rich inline editor unless mode B local HTTP server used with GenOffice app visible | Full control over UX; but lower fidelity, sustained maintenance |
| **Round-trip fidelity** | Best (byte-preserving engine) | Best (same engines) | Best (same engines) | Worst — Tiptap docs explicitly warn DOCX→edit→DOCX not byte-identical; styles/comments/pagination drift |

### External alternatives (facts from research)

- **Tiptap** (/ProseMirror): Apache-2.0 core; Vue 3 bindings exist; DOCX import/export available but feature-support matrix warns against relying on byte-identical round-trip; comments ID mapping, page-layout properties only partially supported; large-document performance issues reported.
- **Univer** (Apache-2.0): the spreadsheet UI core GenOffice itself extends; standalone integration into Vue is possible but non-trivial.
- **SheetJS (`xlsx`)**: community build widely used for read/write; advanced features proprietary; formula evaluation limited.
- **pptxgenjs** (MIT): creation-focused, not a full editor; no native pptx round-trip editing.
- **`docx` (npm, MIT)**: Word generation, not editing existing docx with fidelity.
- **`anydoc` 0.2.5** (already in lightr-vibe Cargo.toml): read-only extraction to Markdown — useful as an AI input adapter, not for writing.

### Recommendation summary

**Preferred path: C first (MCP registration + skill), then a thin companion/tool layer (B-variant), not A, not D.** Rationale:
1. lightr-vibe already has mature MCP registry + skill distribution + ACP session injection — GenOffice is explicitly designed to be consumed that way (including OpenCode config auto-install).
2. It delivers real `.docx/.xlsx/.pptx` with byte-preserving edits immediately, with minimal code and no new UI framework.
3. It keeps AI thinking in your existing agents; GenOffice CLI does building/checking — matches "online agent capability" (agent calls tools).
4. Avoids bundling 170+ MB Electron app and React-in-Vue porting.
5. Inline rich editing can be added later incrementally (Tiptap for MD/HTML notes, custom preview) without blocking value.

### Phased plan

**Phase 0 — Proof of concept (1–2 days, research-only → implementation later)**
- Install GenOffice app on dev machine; register `genoffice mcp` (stdio) via lightr-vibe MCP settings UI; import `skills/genoffice` via Skills settings UI.
- Verify with OpenCode and Claude Code engines: create a docx, xlsx with formulas, pptx from outline; check JSON envelopes and files open in Office/Word.

**Phase 1 — MVP "AI generates Office files" (1–2 weeks)**
- Add an "Office" settings section: launcher path (auto-detect `~/.genoffice/launcher`, standard install paths, or custom), `GENOFFICE_ALLOWED_ROOTS` default = workspace/project roots, optional HTTP mode config (port + token).
- Add a companion Rust MCP server `lightr-office-mcp` (following `lightr_ask_mcp.rs` pattern) exposing **curated** tools (e.g. `office_create_docx`, `office_create_xlsx`, `office_create_pptx`, `office_read`, `office_apply`, `office_audit`) that shell out to the CLI with strict argv (no arbitrary command injection), scoped paths, timeouts, and JSON envelope passthrough. Inject into `mcp_servers_for()` alongside ask/browser/kb.
- Add result rendering: artifact cards in chat with download/open actions (use existing opener plugin); store generated files under project workspace.
- MVP scope: **AI writing** = generate/read/patch docx from Markdown or ops; **Spreadsheet** = generate xlsx from JSON/CSV including formulas, apply cell ops, check; **PPT** = staged deck flow (outline → page specs → build → audit/render) via CLI. No inline visual editor yet; "Open in GenOffice" handoff for edits.

**Phase 2 — Inline editing UX (2–4 weeks, conditional)**
- If user needs in-app WYSIWYG: add an `office` tab kind to `workspace.ts`; embed rendered previews (PNG via `genoffice render`) for PPT/PDF; add a lightweight Tiptap editor for Markdown/HTML→docx path only; keep byte-preserving edits via CLI on save.
- Evaluate GenOffice local HTTP MCP mode (mode B) for a visible editor tab if GenOffice app is installed; this gives real visible editing with `apply_ops` from your agent.

**Phase 3 — Optional deeper reuse (only if product requires it)**
- Vendor selected Apache-2.0 engine packages (`docx-engine`, `pptx-engine`, `xlsx-gateway`, `pipelines`) as TS source into a separate workspace package; use a bundled Node/tsx runtime sidecar; implement Rust↔Node bridge. Only worth it if CLI process overhead / external app dependency becomes unacceptable. Must include LICENSE/NOTICE and rebrand.

### Key risks

1. **External runtime dependency**: CLI ships inside GenOffice app (~170–220 MB installer). Users must install GenOffice; standalone `genoffice.cjs` is not published to npm. Verify whether CLI bundle can be extracted/redistributed alone under Apache-2.0 (likely yes with notices, but jsdom/pdfium/sidecar/resources needed).
2. **Renderer-dependent commands** (`render`, PDF conversion, `create_pdf`, docx→HTML, HTML→docx) spawn hidden GenOffice app; on Linux headless needs xvfb; on Windows/macOS the app must be installed.
3. **MCP client compatibility**: existing journal notes goose-acp MCP discovery issue; verify each engine (OpenCode/Claude Code/Codex/Lightr) before promising.
4. **Large skill file** (82 KB SKILL.md) consumes context; use `--compact-schemas` for MCP and consider a trimmed in-house skill.
5. **Security**: MCP tools read/write files; set `GENOFFICE_ALLOWED_ROOTS` to project roots; token-protect any HTTP binding; do not expose `--host 0.0.0.0` by default; companion wrapper must use fixed argv arrays.
6. **Trademark**: cannot call the fork "GenOffice" or use logos; UI should say "Office tools" and attribute upstream in NOTICE.
7. **Version churn**: repo snapshots advance via squashed commits; pin to a release tag/commit; re-test round-trip fixtures on upgrade.

### Open questions for user

1. Is "online" meaning cloud-hosted SaaS (server-side generation) or the app's online/AI-connected mode? Local-first desktop vs server changes whether HTTP MCP mode is needed.
2. Must users edit Office files **visually inside lightr-vibe**, or is "AI generates/edits files + open externally" acceptable for MVP?
3. Are users expected to have GenOffice installed, or should lightr-vibe bundle a headless runtime (adds ~100+ MB and complexity)?
4. Which formats matter first: Word, Excel, PowerPoint, PDF? Fidelity vs speed tradeoffs differ.
5. Which agents must support the office tools (built-in Lightr agent, OpenCode, Claude Code, Codex, Goose)? MCP support varies.
6. Is Chinese document fidelity (fonts, CJK layout, Noto Sans SC already present) a hard requirement?
7. Any data-compliance requirement that forbids `search/image/media` cloud commands (disable them in MVP)?

### Acceptance criteria (proposed for Phase 1)

- From lightr-vibe chat, an agent can produce a valid `.docx`, `.xlsx` (with live formulas), and `.pptx` using MCP tools, with files appearing in the project workspace.
- Generated files open in Microsoft Office/LibreOffice without repair prompts; untouched bytes preserved (verify with a fixture round-trip check).
- MCP entry visible/toggleable in lightr-vibe Settings; skill importable via existing UI.
- All file operations confined to configured roots; no arbitrary shell command exposure; audit log entry per operation.
- Works with at least OpenCode + Claude Code engines; documented limitation for others.

## Caveats / Not Found

- No hands-on execution of GenOffice CLI/MCP performed (research-only task); POC still required.
- No npm-distributed engine packages; vendoring path untested.
- Context7 was unavailable for library doc lookups (tool schema mismatch); library facts sourced from web search + upstream docs.
