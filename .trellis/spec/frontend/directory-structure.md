# Directory Structure

> How frontend code is organized in this project (Vue 3 + Tauri 2 + Vite).

---

## Overview

The app is a Tauri desktop AI coding workbench ("Lightr-vibe"). The frontend
lives in `src/` (Vue 3 + TypeScript); the Rust shell lives in `src-tauri/`
and is currently minimal (a placeholder `greet` command only — all app data
is mocked in the frontend for now).

---

## Directory Layout

```
src/
├── main.ts                 # App bootstrap: Monaco workers, Pinia, Router
├── App.vue                 # Root: frameless-window drag, NConfigProvider/NMessageProvider
├── components/             # Shared UI primitives used by 2+ features (AppSelect, FileTypeIcon, ...)
├── assets/
│   └── main.css            # Tailwind v4 entry (@import "tailwindcss") + global tweaks
├── composables/            # useXxx() functions (e.g. useConversation, useConversationScroll)
├── layouts/
│   └── WorkspaceShell.vue  # Shared sidebar shell (/tasks, /automations, /knowledge)
├── router/
│   └── index.ts            # Route table
├── services/
│   └── conversationService.ts  # Backend-facing (currently mock) conversation API
├── stores/                 # Pinia setup stores: project.ts, session.ts, workspace.ts
├── types/
│   └── session.ts          # Core domain model types (Session, Message, OpenTab, ...)
├── utils/                  # Pure helpers: appData.ts, file.ts, id.ts, time.ts
└── views/
    ├── ToolsView.vue       # Cross-feature page (AI 工具箱)
    ├── coding/
    │   ├── CodingWorkspace.vue   # Feature root page (owns the sidebar)
    │   └── components/           # Feature-local components (SessionTabs, TopBar, ...)
    └── office/ knowledge/ settings/ tasks/ automations/   # Other feature areas
```

---

## Module Organization

- **Feature-scoped components** live next to their feature page:
  `src/views/<feature>/components/`. Everything the coding workspace needs is
  in `src/views/coding/components/` (e.g. `SessionItem.vue`, `MessageComposer.vue`).
- **Cross-feature pages** stay directly in `src/views/` (`ToolsView.vue`).
- **Genuinely shared UI primitives** live in `src/components/` — only when two or
  more features use them (`AppSelect.vue` + `appSelect.ts`, `FileTypeIcon.vue`,
  `GlobalHeader.vue`, `KnowledgeReferences.vue`, `WorkbenchMenu.vue`). A
  component used by only one feature stays in that feature's `components/`
  directory; do not promote single-use components.
- **Shared pure logic** goes to `src/utils/` (no Vue imports): ID generation
  (`id.ts`), time formatting (`time.ts`), file-type mapping (`file.ts`),
  app data dir resolution (`appData.ts`).
- **Logic that touches Pinia stores** goes to `src/composables/` (`useConversation.ts`).
- **Backend/async data access** goes to `src/services/` — components never
  call mock APIs directly, they go through `conversationService` via a
  composable or store.

### Feature-local state, and the `views/<feature>/*.ts` slot

Task board (10-17-task-board) added a second full feature next to `coding`:

```
src/views/tasks/
├── TasksView.vue          # page (toolbar + 4 columns + dialogs)
├── boardColumns.ts        # feature-local PURE logic (status → column mapping)
├── taskSessionBridge.ts   # task ↔ ACP session orchestration (start chain, turn flow-back)
└── components/            # TaskCard, TaskColumn, TaskStatusChip, TaskEditorDialog,
                           # TaskDetailDialog, useTaskDrag.ts, taskChip.ts (chip visuals)
src/types/task.ts          # domain model (shared by service, store, views)
src/services/taskService.ts + taskMock.ts
src/stores/task.ts
```

- A feature may keep **pure, feature-only** modules directly beside its page
  (`boardColumns.ts`). They are not promoted to `src/utils/` because nothing
  outside the feature imports them — `utils/` stays cross-feature only.
- A feature-scoped composable lives in `views/<feature>/components/` next to
  the components that use it (`useTaskDrag.ts`), not in the global
  `src/composables/`, which is reserved for cross-feature state (`useConversation`).
- **Feature orchestration that is not component state** stays beside the page as a
  plain module: `views/tasks/taskSessionBridge.ts` owns the start chain and the
  turn flow-back subscription. It is not a composable because it holds a
  module-level subscription (registered from `main.ts`), not per-component state.
- Domain types still go to `src/types/` even when one feature owns them —
  the service/store boundary must be able to import them without pulling in a
  view module.


---

## Naming

- Files: `PascalCase.vue` for components/pages, `camelCase.ts` for modules.
- Composables: `useXxx.ts` exporting `useXxx()`.
- Stores: `<domain>.ts` exporting `use<Domain>Store`.
- No path aliases are configured (`tsconfig.json` has no `paths`). All imports
  are **relative** (`../../../stores/workspace`). Keep it that way.

---

## Routing

`src/router/index.ts`: `/` redirects to `/coding`; every page lazy-loads with
`() => import(...)`. `/coding` is a top-level route rather than a nested layout
child, so route changes do not unmount editor state; `CodingWorkspace` renders
`SidebarPanel` itself. Only `/tasks`, `/automations` and `/knowledge` mount
`WorkspaceShell` for the shared sidebar; `/settings`, `/tools` and `/office`
render standalone:

```ts
{
  path: '/coding',
  name: 'coding',
  component: () => import('../views/coding/CodingWorkspace.vue').then((m) => m.default),
}
```

---

## Tauri boundary

- Rust side (`src-tauri/src/lib.rs`) is scaffold-only. Frontend features that
  will eventually need Rust (fs read/write, shell) are mocked behind
  `services/` or `stores/project.ts` — keep that seam so swapping in
  `invoke()` later touches one layer only.
- Tauri APIs are imported **dynamically with fallback** when the code must
  also run in a plain browser dev server — see `src/utils/appData.ts`
  (`await import('@tauri-apps/api/path')` inside try/catch, placeholder
  `~/.lightr-vibe` on failure).
