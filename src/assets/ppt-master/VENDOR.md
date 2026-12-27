# Vendored ppt-master templates, specifications and license

- Upstream: [hugohe3/ppt-master](https://github.com/hugohe3/ppt-master)
- Tag: `v8.0.2` (version `8.0.2`)
- Commit: `55c6df11c0f2655093904960d2f6692027ae124f`
- Commit date: `2026-12-22T16:10:17Z`
- License: MIT (`Copyright (c) 2025-2026 Hugo He`), see `LICENSE` in this directory and embedded in `src/views/office/components/pptMasterBundle.ts` so shipped bundles retain the notice.

## Why pinned

Lightr's conversational slide engine compiles preview thumbnails, sample pages and generated slides from the **same** real layout SVGs and method specifications. Vendoring byte-for-byte into `src/assets/ppt-master/` keeps runtime and Node tests independent of any developer machine path (`D:/Code/Rust/ppt-master` is never read at build or run time) and offline/Tauri-safe.

## File map and integrity

`manifest.json` is the single source of truth for the file list, upstream paths (`skills/ppt-master/...` or root `LICENSE`), exact byte sizes and `sha256` over **raw file bytes**. `.gitattributes` marks `src/assets/ppt-master/** -text` so Git never rewrites CRLF/LF. All 44 upstream files are byte-for-byte copies:

| Group | Upstream paths (under `skills/ppt-master/` unless noted) | Count |
|---|---|---|
| License | root `LICENSE` (mirrored at `LICENSE` here) | 1 |
| Layout SVGs | `templates/layouts/editorial_bleed/templates/*.svg` (10) and `templates/layouts/presentation_core/templates/*.svg` (20), all `1280×720` (`ppt169`) | 30 |
| Layout specs | `templates/layouts/{editorial_bleed,presentation_core}/templates/design_spec.md` | 2 |
| Style specs | `templates/styles/{consulting-decision,academic-research,product-launch,narrative-keynote,technical-deepdive,creative-pitch}/templates/design_spec.md` | 6 |
| Execution guides | `workflows/generate-pptx.md`, `references/{plan-core,executor-base,executor-image,shared-standards-core}.md` | 5 |

Local files in this directory (`manifest.json`, `VENDOR.md`) are **not** upstream files. `scripts/sync-ppt-master.mjs` embeds all 44 upstream files into `src/views/office/components/pptMasterBundle.ts` so Vite builds and Node `node --test` import identical strings without `?raw` loader differences.

## Asset and license audit

- All 30 SVGs contain only SVG primitives (`rect`, `circle`, `line`, `g`, `text`, `defs`/gradients, `metadata`), zero scripts, events, `<foreignObject>`, external URLs or `xlink:href`.
- 20 `<image>` instances across 14 files all reference the same 68-byte **opaque black 1×1 placeholder PNG** (author's own MIT-covered placeholder, SHA-256 `431ced6916a2a21a156e38701afe55bbd7f88969fbbfc56d7fe099d47f265460`). It is never rendered into a Lightr slide: picture slots bind only authorized internal media IDs from `slideMedia`, or the layout is recomposed without a picture slot when no asset is available.
- `19_chart_insight.svg` and `20_table_summary.svg` carry synthetic `Actual/Plan` / `Adoption` demo data in `<metadata>` and SVG fallback shapes. Lightr replaces the entire carrier group with a native `SlideChartElement` / `SlideTableElement` built from the confirmed outline's real data, or never renders those numbers. Fonts are referenced by family name only; **no font binaries** are bundled.
- **Excluded from upstream** (license or scope reasons):
  - `templates/icons/` — `THIRD_PARTY_NOTICES.md` lists CHUNK Icons under CC BY 4.0 and Simple Icons under CC0 + brand trademark rights; not vendored.
  - Python converter code (PyMuPDF dependency is AGPL-3.0) and `scripts/pptx_shapes/data/` (Apache-2.0 / Open-XML data licenses) — not vendored.
  - Layout packs with non-16:9 formats (`presentation_core_43`, `moments_square`, `story_vertical`, `xiaohongshu_post`) and unreviewed `images/` folders — not vendored.

## Non-vendored cross-references in Markdown

The vendored Markdown files mention other upstream docs (`routing.md`, `svg-contract.md`, `semantic-svg.md`, `canvas-formats.md`, `executor-chart.md`, Python scripts under `scripts/`, `spec_lock.md`, etc.). **Those files are intentionally not present.** Runtime code and model prompts must only read from `PPT_MASTER_FILES` in `pptMasterBundle.ts` and never attempt to open referenced paths on disk. Prompts use a Lightr-owned distilled rule card (`LIGHT_EDITOR_RULES` in `pptMaster.ts`) derived from the vendored commit, not raw whole-file concatenation.

## Explicit local policy adaptations (documented overrides)

Upstream prose rules are adapted at compile time in `pptMaster.ts`, without editing upstream files:

1. **Style specs are method defaults, themes own color/typography skin**: `design_spec.md` (`kind: style`) explicitly supplies method and composition defaults, not brand palette. Lightr maps `SlideTheme` palette and safe fonts onto prototype paint and lifts low-contrast prototype text (`#94A3B8` at ~2.4:1 on light panels) to WCAG-verified text colors against the actual composited background.
2. **Fidelity labels**: native text/shape/image/chart/table objects are `Native-stable`; uniform text-frame merging of `<tspan>` runs and solid translucent scrims replacing gradient scrims are `Native-normalized` / `Approximate` and recorded; complex curves/paths are either locally rasterized per-element or approximated with an editable native shape and recorded in `SlidePage.design.fallbacks` (visible and revertible via `revertSlideFallback`).
3. **Background polarity & scrims**: ordinary non-photo content pages keep consistent light/background polarity (`presentation_core` layouts); full-bleed photography + translucent scrims (`opacity ≤ 0.78`, per `executor-base.md` §1.2) are used on heroes/chapters/closings and deliberate photo spreads. Gradient scrims become native solid `rect` + `fill-opacity` (`Native-normalized`) so Konva, HTML preview and PPTX render the same shape without breaking `p:bg` ordering.
4. **Visual review policy override**: `consulting-decision/design_spec.md` marks §VII `visual-review-trigger: explicit-user-only`. Lightr PRD R5 explicitly overrides **local** rule/pixel review to run after generation (never auto-sends screenshots). Sending screenshots to a vision model is separately gated by **both** explicit user opt-in (`visionReview: true`) **and** server-verified model `supports_vision == Some(true)` plus `allow_images == true`. Repair is bounded to one consolidated pass over affected target pages only (`generate-pptx.md` bounded repair rule), and Lightr never claims visual-model screenshot review when vision is unavailable or disabled.
5. **Network and billing**: upstream `generate-pptx.md` defaults unrestricted images toward web/AI prefetch. Lightr scope overrides this: default sources are local SVG / native shapes only; web/gallery/paid generation run only through `slideMedia.resolveMedia` with user-enabled options, and failed/missing images trigger local re-layout with zero external requests.
6. **Canvas & export units**: upstream `ppt169` is `1280×720` (`1 px = 0.75 pt`). Lightr compiles `1280×720` → logical `960×540` (`×0.75`), and exports PPTX with `LAYOUT_WIDE` (`960×540 pt`) so 1 logical unit = 1 pt = `12,700 EMU` and `importSlides` round-trips positions and font sizes 1:1.

## Local regeneration and update steps

- Rebuild TS bundle from vendored files only (offline, no upstream checkout): `node scripts/sync-ppt-master.mjs`.
- Verify hashes and generated bundle without writing: `node scripts/sync-ppt-master.mjs --check` (also run by tests).
- Intentional local resource replacement test/dev workflow: edit a copy or vendored file, then `node scripts/sync-ppt-master.mjs --update-hashes` updates manifest hashes and the TS bundle together (tests assert that changing an SVG changes compiled `SlidePage` geometry/rendering).
- Re-import a new upstream release (read-only against upstream checkout): `node scripts/sync-ppt-master.mjs --from <ppt-master-repo-root>` (reads `git rev-parse HEAD`, tag and `SKILL.md` metadata; update this document's version table afterwards).
