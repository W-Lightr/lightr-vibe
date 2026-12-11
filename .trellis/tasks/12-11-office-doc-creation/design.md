# Design — AI Office 文档创作入口与工作区

## 目标与边界

- 目标：首页入口 + 独立 Office 窗口 + 三模式工作区骨架 + 可用的轻量 Word 可视化编辑器。
- 边界：本切片只做前端壳与原生 contenteditable 编辑，不引入 Tiptap/Univer/Konva，不接 GenOffice，不改 Rust。
- 设计原则：复用现有窗口范式、路由范式、Tailwind 语义 token、lucide 图标、naive-ui 行为组件。

## 架构与数据流

```text
HomeView
  └─ features[] 新增「文档创作」
       └─ openOfficeWindow()
            ├─ Tauri: new WebviewWindow('office-window', url: 'office-window')
            │    └─ 已存在 → unminimize/show/focus
            └─ 浏览器: router.push('/office')

Router
  ├─ /office-window  → OfficeWorkspaceView（独立窗口，无 WorkspaceShell）
  └─ /office         → OfficeWorkspaceView（浏览器回退）

OfficeWorkspaceView
  ├─ 顶部窗口栏（drag region + 窗口三键）
  ├─ 左侧模式栏（文档 / 表格 / 演示）
  ├─ 主区域
  │    ├─ WordEditor（文档模式）
  │    └─ OfficeComingSoon（表格/演示）
  └─ OfficeAiPanel（Lightr Agent 骨架）
```

## 文件与职责

| 文件 | 职责 |
|---|---|
| `src/utils/officeWindow.ts` | 单例创建/聚焦 `office-window`，并发去重，调用 `window_apply_rounded` |
| `src/router/index.ts` | 新增 `/office-window` 与 `/office` 路由 |
| `src/views/HomeView.vue` | 新增入口卡片与打开逻辑 |
| `src/types/office.ts` | `OfficeMode` 字符串字面量联合类型 |
| `src/views/office/OfficeWorkspaceView.vue` | 窗口布局、模式切换、窗口三键 |
| `src/views/office/components/OfficeSidebar.vue` | 左侧模式导航与新建提示 |
| `src/views/office/components/WordEditor.vue` | 标题、工具栏、contenteditable、字数、本地草稿 |
| `src/views/office/components/OfficeAiPanel.vue` | Lightr Agent 面板骨架与未接入提示 |
| `src/views/office/components/OfficeComingSoon.vue` | 表格/演示空状态 |

## 窗口契约

- Label：`office-window`（全局唯一）。
- URL：`office-window`（Tauri 路由）。
- 尺寸：1280 × 860，最小 1000 × 680，居中，`decorations: false`，`shadow: true`。
- 创建后调用 `invoke('window_apply_rounded', { label: 'office-window' })`。
- 并发去重：模块级 `inFlight` Promise，避免双击创建多个窗口。
- 已存在：`unminimize()` → `show()` → `setFocus()`。
- 非 Tauri：返回 `false`，调用方回退 `router.push('/office')`。

## WordEditor 设计

- 无新增依赖，使用原生 `contenteditable`。
- 工具栏通过 `document.execCommand` 执行格式命令：
  - `undo` / `redo`
  - `bold` / `italic` / `underline`
  - `formatBlock` (`h1` / `h2` / `p`)
  - `insertUnorderedList` / `insertOrderedList`
  - `justifyLeft` / `justifyCenter` / `justifyRight`
- 编辑区使用 `white-space: pre-wrap`，支持中文输入与换行。
- 占位提示：`:empty::before` + `data-placeholder`。
- 字数统计：读取 `innerText`，去除首尾空白后按字符数统计（中文场景比按空格分词更直观）。
- 本地草稿：
  - localStorage key：`lightr.office.docDraft.v1`
  - 结构：`{ title: string; html: string; updatedAt: number }`
  - 输入后 400ms 防抖保存；`onBeforeUnmount` 清理 timer。
  - 初始化时读取并恢复；损坏/缺失时使用空草稿。
- 安全：contenteditable 不渲染外部 HTML；草稿只来自本机 localStorage。工具栏不使用 `v-html`。

## UI 规范

- 表面层级：`surface-app` 背景 → `surface-panel` 侧栏/右侧面板 → `surface-raised` 编辑纸面。
- 文字：正文 14px（`text-body`），标题 `text-title`，辅助 `text-caption`。
- 颜色：中性灰为主，黑色仅用于 active/focus；关闭按钮 hover 红色。
- 圆角/阴影：`rounded-card`、`shadow-elev-1`，不直接使用 Tailwind `shadow-*`。
- 拖拽区：顶部栏 `data-drag-region`，按钮容器 `data-no-drag`。
- 中文 UI 文案，中英文之间加空格。

## 关键取舍

1. **不引入 Tiptap**：本切片目标是入口与壳，原生 contenteditable 足以验证窗口、布局与交互；避免在未确认编辑器方案前增加依赖。
2. **独立窗口而不是主窗口路由**：符合用户明确要求；复用设置窗口的单例范式，风险低。
3. **浏览器回退 `/office`**：保证 `pnpm dev` 下可验收，不要求每次启动 Tauri。
4. **AI 面板只做骨架**：不伪造 AI 回复；明确提示下一阶段接 Lightr Agent，避免产品预期错位。
5. **草稿只存 localStorage**：本切片不做文件系统写入，避免与未来文档引擎的保存契约冲突。

## 风险与缓解

- `document.execCommand` 已废弃但 WebView 仍支持；本切片接受，后续 Tiptap 接入时替换。
- contenteditable 的 HTML 结构不可控；本切片只做轻量编辑，不做 docx 往返。
- 独立窗口在浏览器 dev 不存在；用 `/office` 回退保证可验证。
- 窗口创建失败：toast 报错，不阻塞主窗口。
