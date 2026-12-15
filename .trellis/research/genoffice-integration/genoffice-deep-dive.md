# Research: GenOffice deep dive (repo structure, engines, CLI/MCP, license, tech stack)

- **Query**: Investigate genspark-ai/genoffice repo structure, packages, LICENSE, CONTRIBUTING, engine packages, CLI README, MCP docs, tech stack; determine reusable components.
- **Scope**: external (GitHub API + raw files + web search)
- **Date**: 2026-12-10

## Findings

### Repository facts (verified 2026-12-10)

| Item | Value |
|---|---|
| Repo | `genspark-ai/genoffice`, public, Apache-2.0, TypeScript |
| Stars / forks / open issues | 13,988 / 1,914 / 120 |
| Created / pushed | 2026-07-31 / 2026-12-10 (active) |
| Latest release | v0.14.625 (2026-12), signed macOS/Windows installers + deb/rpm/AppImage |
| Repo size | ~124 MB git; TypeScript ~75M lines-ish (GitHub language bytes), CSS 1.6M, Rust 1.5M |
| Default branch | main |
| Workspaces | `apps/*`, `packages/*` (npm workspaces) |
| Node engine | `>=22.12.0`, npm `>=10` |
| License | Apache-2.0 (Copyright 2026 Mainfunc, Inc.) **except `ee/` (Enterprise License, currently empty placeholder)** |
| Repo workflow | GitHub mirror of private tree; snapshots squash-merged; external PRs accepted then imported with attribution |

Sources:
- https://api.github.com/repos/genspark-ai/genoffice
- https://raw.githubusercontent.com/genspark-ai/genoffice/main/LICENSE
- https://raw.githubusercontent.com/genspark-ai/genoffice/main/NOTICE
- https://raw.githubusercontent.com/genspark-ai/genoffice/main/CONTRIBUTING.md
- https://raw.githubusercontent.com/genspark-ai/genoffice/main/package.json

### Top-level layout

```
apps/          docs sheets slides pdf markdown html whiteboard shell   ← 8 Electron apps (7 editors + shell host)
packages/      i18n electron-utils font-metrics zip-gate docx-engine pdf2docx html2docx
               compound-file doc2docx hwp2docx odf2ooxml file-parse ppt2pptx pptx-engine
               xlsx-gateway pptx-ops pptx-render pipelines ai-search agent-core ai-provider
               project-store cli ui
native/        (native helpers)
ee/            LICENSE + README (empty enterprise placeholder)
skills/        genoffice/SKILL.md + recommended/
tools/         scripts (notices, ooxml-validate, docs-icon-library, slides-thesaurus, …)
fixtures/, e2e/, docs/
```

Key source-file scale observations (from git tree):
- `apps/docs/src/main/docs-main.ts` ≈ 504 KB, `apps/docs/src/renderer/App.tsx` ≈ 614 KB, `AiPanel.tsx` ≈ 85 KB — the editors are very large monolithic modules; porting their UI wholesale is unrealistic.
- 24 workspace packages, most marked `private: true` (see below).

### Engine packages (pure TypeScript, unit-tested, Electron-free)

From `CONTRIBUTING.md` and each `packages/*/package.json`:

| Package | Role | Notable deps |
|---|---|---|
| `@genoffice/docx-engine` | docx parse → block tree (`docxIndex` anchors), OOXML fragment gen, byte-level paragraph patching, zip-splice, lazy media, doc-properties | fast-xml-parser, jszip, utif2, pptx-engine, agent-core |
| `@genoffice/pptx-engine` | pptx model, byte anchors, inheritance resolution, OOXML fragments, element-patch save; chart/SmartArt/3D/anim modules | jszip, fast-xml-parser |
| `@genoffice/pptx-ops` | validated, journaled edit ops (same ops the in-app AI uses) | docx-engine, pptx-engine, pptx-render |
| `@genoffice/pptx-render` | pptx rendering | (rendering deps) |
| `@genoffice/xlsx-gateway` | xlsx write gateway + workbook domain logic (OOXML patching, CSV import, DSL, pivots, charts); **no Electron, no Univer** | jszip, numfmt, zod |
| `@genoffice/pipelines` | Electron-free generation stages + agent guides (slides today; docs/html planned) | pptx-engine, pptx-render |
| `@genoffice/agent-core` | generic ReAct agent loop: pluggable skills + pluggable LLM transport | (zero runtime deps) |
| `@genoffice/ai-provider` | multi-provider LLM streaming/one-shot (Claude/Gemini/DeepSeek/OpenAI/custom) | agent-core |
| `@genoffice/ai-search` | Genspark auth + web/image search tools | — |
| `@genoffice/file-parse` | attachment text extraction (PDF/Office/text; images flagged) | pdfjs-dist, word-extractor, ppt-to-text, cfb |
| `@genoffice/pdf2docx` / `html2docx` / `hwp2docx` / `doc2docx` / `odf2ooxml` / `ppt2pptx` | local format conversion engines | — |
| `@genoffice/zip-gate` / `compound-file` / `font-metrics` / `i18n` / `project-store` / `electron-utils` / `ui` | support libs; `ui` is React 19 renderer kit | react (peer) |

Rust xlsx sidecar: `apps/sheets/native/xlsx-engine` (runs as sidecar process; uses calamine + IronCalc). Windows clipboard helper: `native/win-clipboard-helper`.

### Byte-preserving round trip (core value)

```
open docx ─► archive original by hash (never touched)
          ─► docx-engine parses word/document.xml top-level elements (w:p / w:tbl / …)
          ─► Block tree, each block anchored by docxIndex + original XML slice
          ─► Tiptap streaming editor (manual + AI editing, dirty tracking)
save      ─► dirty blocks → OOXML fragments (referencing existing styles only)
          ─► splice into original document.xml (untouched blocks keep original bytes)
          ─► repack zip; all other entries copied byte-for-byte
```
Same philosophy in sheets/slides: original file is source of truth, narrow patches, untouched content survives (CONTRIBUTING.md "Architecture notes"; README "How it works").

### UI / tech stack

- 8 Electron apps (Docs, Sheets, Slides, PDF, Markdown, HTML, Whiteboard, shell), React 19 renderer, Tiptap/ProseMirror for Docs+Markdown, Univer (Apache-2.0) spreadsheet core, Konva canvas for Slides/Sheets charts, CodeMirror for HTML, PDFium WASM, pdf.js, pdf-lib, Mermaid, KaTeX, openType.js, JSZip, fast-xml-parser, Fluent UI icons, electron-updater.
- Theme via `data-theme` + CSS custom properties in `packages/ui/src/tokens.css` (light/dark/system). Document colors are data, not re-themed on export.
- All runtime deps permissive (MIT/Apache-2.0/BSD-3-Clause/OFL) — `npm run licenses` enforces allowlist; `npm run notices` generates THIRD-PARTY-NOTICES.txt.

### CLI (`@genoffice/cli`, v0.10.0, private)

Full reference: https://github.com/genspark-ai/genoffice/blob/main/packages/cli/README.md

- Runs headless on the app's bundled Node runtime (`ELECTRON_RUN_AS_NODE`); shipped inside installed app (e.g. Windows `<install>\resources\cli`, macOS `Contents/Resources/cli`), added to PATH by installers; `~/.genoffice/launcher` records launcher dir. No separate runtime install if app installed.
- Commands: `info`, `convert`, `create` (docx/xlsx/pptx/pdf), `docs read|apply|check|compare`, `sheet read|apply|check|links`, `slides read|check|apply|audit|render|replace|prompt`, `render`, `open`, `merge` (template `{{key}}` fill), `guide`, `capabilities`, `search`, `image`, `media`, `skill`, `install-cli`, `mcp`.
- JSON envelope: `{status, command, summary, output_path?, warnings?, detail?}`; errors `{status:"error", code, error, message, suggestion?, detail?}`; exit codes 0/1/2/3/4. Atomic ops with guided errors; `--dry-run` supported.
- Word/Markdown paths run editors under jsdom (shipped beside bundle) — modules imported from app renderers by relative path, not yet extracted to packages.
- Workbook writes via `@genoffice/xlsx-gateway`; formulas evaluated by sidecar so cached values are present.
- Headless limitations: `refresh_pivot` and editor-session object edits refused; `render`, PDF conversion and `create_pdf` spawn hidden GenOffice process → headless host needs app installed + virtual display on Linux (`xvfb-run`).
- Layout: `src/cli.ts` (embeddable `runCli()`), `src/registry.ts` (`CommandDef` table), `src/commands/*`, `src/dom.ts` (jsdom), `src/formats/*`, `src/resources.ts` (locates pdfium wasm/sidecar/OCR), `src/mcp/*`.
- Path policy: `GENOFFICE_ALLOWED_ROOTS` confines reads/writes, symlinks resolved; refuses in-place rewrite of file open in GenOffice tab (exit 2, `detail.gui_pid`); JSON audit log `~/.genoffice/cli-audit.jsonl`.
- Cloud: only `search`, `image`, `media` send data off-machine (provider-configured); everything else local.

### MCP server (three modes)

| Mode | Transport | Use |
|---|---|---|
| A `genoffice mcp` | stdio | Assistant starts it; GenOffice need not be open. ~29 tools + `genoffice://guide/*` resources. Ops/specs/markdown inline (scratch dir). One tool per CLI verb: `info`, `convert`, `create_docx`, `create_xlsx`, `create_pptx`, `create_pdf`, `docs_read/apply/check`, `sheet_*`, `slides_*`, `render`, `guide`, `search`, `image`, `media`, `open`, plus `deck_start→deck_page→deck_build→deck_replace`. |
| B Local HTTP server inside app | Streamable HTTP + legacy SSE at `http://127.0.0.1:3093/mcp` | Drives a **visible Word editor tab**: `create_session`, `insert_content`, `replace_blocks`, `apply_ops`, `read_document`, `save_session`. Off by default; enable in settings. |
| C `genoffice mcp --http <port>` | Streamable HTTP | Same stdio tool set for remote/container clients. `PUT /files/<name>` upload → URL; all file params accept http(s) URL; outputs return `output_url` + embedded resource; per-session scratch dir; `open`/`selection` not registered; non-loopback bind requires `--token`; `GENOFFICE_ALLOWED_ROOTS` confines paths. |

- MCP SDK: `@modelcontextprotocol/sdk` ^1.32.1, zod ^4.6.7; `mcp --compact-schemas` advertises plain arrays for small-context clients.
- Auto-registration for Claude Code (`~/.claude.json`), Codex (`~/.codex/config.toml`), Cursor, Gemini, Copilot, **OpenCode (`~/.config/opencode/opencode.json`)**, Windsurf, DeepSeekRuntime.
- Workflow guide resources (`genoffice://guide/docs|sheets|slides|slides/design|slides/spec`) carry instructions so no skill required. Demo: 38 MCP calls, ~13 min for a full 8-slide deck with search/images/audit/render loop — proving agent-only generation works over MCP.

### Skill

`skills/genoffice/SKILL.md` (82 KB, version 2.75.0, cli >=0.9.0): teaches agent when to use CLI, read before edit, staged deck workflow, JSON envelope semantics, error table. Install via `npx skills add genspark-ai/genoffice`, in-app settings, or `genoffice skill install --dir`.

### License / distribution caveats (critical)

1. **All internal packages are `"private": true`** — confirmed for cli, docx-engine, pptx-engine, pptx-ops, xlsx-gateway, agent-core, ai-provider, file-parse, pipelines, ui. npm registry lookups for `@genoffice/docx-engine` and `genoffice` return 404. There is **no npm package to install**; "reuse engine packages" means vendoring/cloning source into your repo (Apache-2.0 permits this) and importing TS source directly (needs a TS-aware loader/bundler). Community `mcp-genoffice` (MIT, 5 stars) does exactly this: SHA-pinned shallow clone + `npm install` + `tsx` loader, or `GENOFFICE_SRC` pointing to a local clone.
2. Apache-2.0 redistribution duties: include LICENSE + NOTICE, preserve attribution, mark modified files. Trademarks "GenOffice"/"Genspark" not licensed — rebrand required for forks. `ee/` is separate non-Apache license (currently empty) — do not touch/copy it.
3. Third-party notices must be regenerated (`node tools/gen-third-party-notices.mjs`) if redistributing bundled deps; fonts OFL; Unicode/WordNet license files present.
4. README claims "free for individuals and teams"; no paid tier for apps; analytics in official builds (disable in settings) never sends document content.

### External references

- Repo: https://github.com/genspark-ai/genoffice
- CLI reference: https://github.com/genspark-ai/genoffice/blob/main/packages/cli/README.md
- CONTRIBUTING (engine tour): https://github.com/genspark-ai/genoffice/blob/main/CONTRIBUTING.md
- Skill: https://github.com/genspark-ai/genoffice/blob/main/skills/genoffice/SKILL.md
- Community engine-loader example: https://github.com/criptogus/mcp-genoffice (MIT) — confirms private-package/TS-source situation
- Tiptap DOCX conversion caveats: https://tiptap.dev/docs/conversion/getting-started/feature-support-matrix ("Don't rely on a DOCX → edit → DOCX cycle producing the original file")

## Caveats / Not Found

- Did not clone full repo locally; package dependency graphs inferred from manifests, not runtime-tested.
- Exact MCP tool count varies by README snapshot (29 tools stated in one place; CLI README table derived from command registry) — treat as ~29–40 tools.
- No published npm artifacts; no Docker image found; no hosted cloud API for Office editing (cloud features are search/image/media only).
- GenOffice app installers are ~170–220 MB each (bundle includes Electron/Chromium/pdfium/WASM/fonts) — heavy if redistributed.
