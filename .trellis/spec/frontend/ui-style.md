# UI Style

> Visual design language of Lightr-vibe. **Refined neutral desktop tool**:
> layered neutral surfaces + a monochrome (black/neutral) accent + a small but deliberate
> type scale + low-opacity elevation. Think Linear (light) / Raycast rather
> than a flat wireframe. High information density is preserved.

All tokens live in `src/assets/main.css` (`@theme` + base layer). Components
consume semantic utilities (`text-body`, `bg-surface-panel`,
`border-line-subtle`, `shadow-elev-1`, …) instead of raw hex values or
one-off arbitrary sizes.

---

## Typography

### Font stack

```css
--font-sans: "Inter Variable", "Noto Sans SC Variable", "Segoe UI Variable Text",
  "Segoe UI", -apple-system, BlinkMacSystemFont, "PingFang SC",
  "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei",
  "Noto Sans SC", system-ui, sans-serif;
--font-mono: "JetBrains Mono Variable", "Cascadia Code", "Cascadia Mono",
  ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
```

- Fonts are **bundled locally** (`@fontsource-variable/inter`,
  `@fontsource-variable/noto-sans-sc`, `@fontsource-variable/jetbrains-mono`,
  imported in `src/main.ts`). No network requests, no FOUT.
- Inter covers Latin/digits; Noto Sans SC Variable covers Chinese (split into
  unicode-range shards); JetBrains Mono is used for code, paths and IDs.
- Keep the system fallbacks listed above for the first paint and for weights
  missing from a subset.
- Global `-webkit-font-smoothing: antialiased`, `font-synthesis: none`.
- `html body` uses an unlayered `!important` rule because naive-ui injects an
  unlayered `body` font-family that otherwise wins over `@layer base`.

### Semantic scale

| Token | Size / line-height | Use |
|---|---|---|
| `text-micro` | 11 / 15 | badges, shortcuts, tertiary metadata |
| `text-caption` | 12 / 17 | group labels, timestamps, counts, helper text |
| `text-body-sm` | 13 / 20 | form labels, secondary body, dense rows |
| `text-body` | 14 / 22 | default body, form labels, secondary body |
| `text-body-lg` | 15 / 24 | sidebar nav & session rows, right-panel file tree, conversation body, composer |
| `text-title-sm` | 15 / 22 | card / section titles (`font-semibold`) |
| `text-title` | 16 / 24 | page and panel titles (`font-semibold`) |
| `text-display` | 20 / 28 | empty-state / dialog headlines |
| `text-hero` | 28 / 36 | Home hero only |

Rules:

- **Chinese body text is never below 14px.** 12px is for short labels and
  metadata only; 11px is the floor.
- **No negative letter-spacing** (Chinese glyphs get muddy). Positive tracking
  is allowed on micro/caption labels.
- Weights: 400 default, 500 emphasis, 600 titles. Never use `font-bold`
  (`700`) for Chinese — most CJK fonts synthesize it and it renders fuzzy.
- Numbers that align in columns (times, counts, token usage) get `.tnum`
  (`font-variant-numeric: tabular-nums`).
- Conversation markdown (`.md-body` in `MarkdownContent.vue`) uses **15px / 1.7**
  for readability; inline code and tables 13.5px, headings 16px.
- Truncation idiom stays `min-w-0 flex-1 truncate`.

---

## Color & surfaces

Surfaces form three layers; depth comes from **layer contrast + 1px hairline +
very light shadow**, not from heavy borders.

| Token | Value | Use |
|---|---|---|
| `surface-app` | `#f7f7f9` | window / content background |
| `surface-panel` | `#f1f1f4` | sidebar, secondary columns |
| `surface-raised` | `#ffffff` | cards, inputs, popovers |
| `surface-hover` | `rgba(17,24,39,.05)` | row / button hover |
| `surface-active` | `rgba(17,24,39,.085)` | selected row / active nav |
| `line-subtle` | `rgba(17,24,39,.06)` | card & panel hairlines |
| `line` | `rgba(17,24,39,.10)` | input borders, dividers |
| `line-strong` | `rgba(17,24,39,.16)` | hover border, emphasized edge |
| `focus-ring` | `rgba(59,130,246,.16)` | 3px focus halo |
| `accent` | `#171717` | the only accent (neutral-900) |

Text roles:

- Primary `neutral-900` / body `neutral-700` / secondary `neutral-500`.
- **`neutral-400` is decorative only** (icons, separators). It is 2.4:1 on
  white and must not carry information. Secondary text must be ≥ `neutral-500`
  (#737373, 4.74:1).
- `red-500/600` only for destructive actions and the window close hover.
- `green` only for status dots (Skills/MCP enabled glow); `amber` only for
  warnings. No gradients, no multi-hue decoration.

---

## Shape, elevation, spacing

- **Radius**: `rounded-md` (6) micro, `rounded-lg` (8) controls/rows,
  `rounded-card` (10) cards, `rounded-xl` (12) dialogs/popovers.
- **Shadows** (all very low opacity):
  - `shadow-elev-1`: cards, inputs, user bubbles.
  - `shadow-elev-2`: dropdowns, popovers, hovered cards.
  - `shadow-elev-3`: dialogs, confirm sheets.
  Never use Tailwind's `shadow-sm/md/lg` directly.
- **Heights**: icon buttons 28, dense rows 30, nav rows 34, list rows 34–36,
  toolbars 40, settings headers 48.
- **Spacing**: 4px grid. Card padding 12–16, section gap 12–16, tight gaps
  (`gap-1`–`gap-2.5`) inside rows.
- **Icons**: lucide, 16px default / 14 dense / 12 minimum, at rest
  `neutral-500`, following adjacent text color.
- **Focus**: custom inputs use `.field-focus` (neutral-900 border + 3px halo);
  keyboard focus falls back to a global `:focus-visible` outline.

---

## Layout & window chrome

- **Frameless custom window**: drag via `[data-drag-region]`, interactive
  elements excluded via `[data-no-drag]` (logic in `App.vue`). Custom
  minimize/maximize/close buttons top-right; **close hover = `bg-red-500` +
  `text-white`** (Windows convention).
  On Windows 11 the window keeps native rounded corners + a soft DWM outline:
  `shadow: true` (tauri.conf.json and the settings `WebviewWindow`) plus
  `apply_rounded_window()` in `src-tauri/src/lib.rs` (DWMWA corner preference
  ROUND + `#D4D4D8` border color). JS-created windows must call the
  `window_apply_rounded` command after `tauri://created`.
- **Chrome-style tab strip** (`SessionTabs.vue`): `surface-panel` strip;
  active tab is `surface-raised` with `rounded-t-xl` and cuts through the 1px
  bottom hairline; inactive tabs blend into the strip. Horizontal overflow
  scrolls with hidden scrollbars.
- **Three-pane workspace** with custom drag splitters (pointer events in
  `CodingWorkspace.vue`); left 200–480px, right 260–560px. Splitter line uses
  `--color-line`, hover `#171717`.
- **No left-edge vertical bars** to mark selection or emphasize cards
  (user preference). Use full-row background + weight + optional shadow.

---

## Motion & states

- Transitions are short and property-specific: `transition-colors` for hover,
  `transition-transform` for press/rotate, `duration-150/200`.
  Do not use `transition: all`.
- **Generating / running** = `animate-pulse` neutral dot or `LoaderCircle`
  spin in `text-neutral-700`.
- **Streaming text** = pulsing caret bar.
- **Disabled** = `opacity-40 cursor-not-allowed` (not color swaps).
- **Hover-revealed controls**: `opacity-0` → `group-hover:opacity-100`,
  keep `focus-visible:opacity-100`, reserve layout space.
- Hover feedback is a surface step (`surface-hover` / `surface-active`);
  cards may also lift with `-translate-y-0.5` + `shadow-elev-2` on hover.
- Respect `prefers-reduced-motion` for any looping animation.

---

## Dropdowns (Codex style)

All dropdowns share one look and one component. Native `<select>` is
**forbidden** — its menu is rendered by the OS and cannot be themed.

- **`src/components/AppSelect.vue` is the default dropdown** for every
  single-select in the app (settings, composer, toolbars, dialogs, list rows).
  Its option type lives in `src/components/appSelect.ts`.
- Trigger:
  - `size="md"` → `h-8 px-2.5 text-body-sm`; `size="sm"` → `h-7 px-2 text-caption`.
  - `rounded-lg border border-line bg-white`, hover `border-line-strong`
    (+ `surface-hover/40`), disabled `opacity-50`.
  - Value `neutral-800`, placeholder `neutral-400`; long text truncates with
    `min-w-0 flex-1 truncate`. `block` fills the parent; `triggerLabel`
    overrides the display text without changing the value (e.g. `3/7 个文件`).
- Menu (Teleported to `body`, `position: fixed`, `z-index: 2000`):
  - `rounded-xl border border-line bg-white p-1`, one-off low-opacity shadow
    (same recipe as `shadow-elev-3`), `max-height: 320px`, scrolls inside.
  - Opens below the trigger; flips above when there is less than 200px of
    viewport space. Closes on outside mousedown, wheel/scroll and resize.
  - Option row `h-8 rounded-md px-2 text-body-sm` (sm: `h-7 text-caption`),
    hover `surface-hover`, selected item `font-medium` + `Check` icon on the
    right, disabled item `neutral-400` with a `hint` such as `不可用`.
- Keyboard: `↑/↓`, `Home/End`, `Enter/Space`, `Esc`, `Tab` closes; the trigger
  is `div[role=combobox]` (not `<button>`) so page-level button styles never
  leak in. Always pass `aria-label` when there is no visible label.
- Value contract: `string | number`; `null`/`undefined` shows the placeholder.
  Boolean/union values are mapped at the call site (e.g. `value === 'true'`),
  and "follow default" options use `''` rather than `null`.

**naive-ui `NSelect`** stays allowed only when the widget needs behavior that
`AppSelect` does not model (filterable/async/multiple/grouped options). Its
visual skin is centralized: `App.vue` `themeOverrides.Select.menuBoxShadow`
and `themeOverrides.InternalSelectMenu` (menu radius 10, row 32/28, hover
`rgba(17,24,39,.045)`, selected check `#171717`, text `#404040`). Do not skin
individual `NSelect` instances.

---

## Component-library boundary

- naive-ui is used for behavior-heavy widgets (complex NSelect, NPopconfirm,
  NDropdown, dialogs). Visual chrome is hand-built with Tailwind.
- **`App.vue` owns global naive-ui theming** via `themeOverrides`
  (`common`, `Input`, `InternalSelection`, `Select`, `InternalSelectMenu`,
  `Popover`, `Dropdown`, `Tooltip`, `Dialog`, `Button`, `Message`). Keep radius
  (8/10/12), heights (34/30), font size (14/13), borders, shadows and dropdown
  menu metrics centralized there.
- Dropdowns: single-select uses `AppSelect.vue`; native `<select>` is not
  allowed. Only filterable/async/multiple selects may use globally themed
  `NSelect`.
- Do **not** add per-component `:deep(.n-*)` skinning unless the override is
  layout-specific. Do not introduce a second component library.
- Monaco editor: light `vs` theme. xterm: `{ background: '#171717',
  foreground: '#e5e5e5' }` — the only dark surface in the app.

---

## Language

All user-facing strings are **Chinese** (buttons, labels, placeholders,
`title` tooltips). Follow the spacing convention: put a space between Chinese
and Latin/number (`共 3 个任务`), use full-width punctuation, no italics.

---

## Quick checklist for new UI

1. Use `surface-app` → `surface-panel` → `surface-raised` layering; cards get
   `card-surface` (radius 10 + hairline + elev-1), not ad-hoc borders.
2. Body text `text-body` (14px); captions `text-caption` (12px); never below
   11px; no negative tracking; Chinese weights 400/500/600 only.
3. Grays for hierarchy, black only for active/generating/focus, red only for
   destructive/close. `neutral-400` never carries information.
4. Inputs: `rounded-lg`, `border-line`, `bg-surface-raised`, `.field-focus`.
5. Dropdowns: `AppSelect` (never `<select>`); menus `rounded-xl` + hairline +
   low shadow, 32px rows, `Check` on the selected row.
6. Buttons/rows: `rounded-lg`, hover `surface-hover`, selected
   `surface-active` + `font-medium`.
7. Dialogs/popovers: `rounded-xl`, `line-subtle`, `shadow-elev-2/3`.
8. lucide icon 16/14/12, matching adjacent text color.
9. Inside the drag region, add `data-no-drag` to anything interactive.
10. Chinese copy; numbers use `.tnum`; keep density, no giant whitespace.
