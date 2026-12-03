# 执行计划：界面视觉系统重构

## 验证命令

```bash
pnpm build          # vue-tsc --noEmit && vite build
pnpm dev            # 浏览器 dev，逐屏目检（无 Tauri 依赖）
```

需要桌面端核对窗口控件/拖拽时：`pnpm dev:tauri`。

## 阶段 0 · 基线记录

- [ ] 启动 `pnpm dev`，截取改造前基线：侧栏、设置-「Agent 管理」、设置-MCP、会话空状态、会话消息页。
- [ ] 记录当前关键数值（侧栏行高 36、分组标题 11px、正文 13px、卡片无阴影）。
- 回滚点：无需回滚，纯观察。

## 阶段 1 · 全局 token（`main.css`）

- [ ] 在 `@theme` 注册：
  - `--font-sans` / `--font-mono`
  - `--text-micro` / `--text-caption` / `--text-body-sm` / `--text-body` /
    `--text-title-sm` / `--text-title` / `--text-display` / `--text-hero`
    （含 `--text-*--line-height` 与 `--text-*--letter-spacing`）
  - `--color-surface-app` / `--color-surface-panel` / `--color-surface-raised` /
    `--color-surface-hover` / `--color-surface-active`
  - `--color-line-subtle` / `--color-line` / `--color-line-strong` / `--color-focus-ring`
  - `--shadow-elev-1` / `--shadow-elev-2` / `--shadow-elev-3`
  - `--radius-card`
- [ ] `@layer base`：
  - `html/body` 字体、字号、行高、背景、`-webkit-font-smoothing`、`font-synthesis`
  - `::selection` 蓝色低透明度
  - `:focus-visible` 统一外环（不覆盖 input 自身 focus）
- [ ] 新增 `.tnum { font-variant-numeric: tabular-nums; }`
- [ ] 滚动条颜色改为 `rgba(17,24,39,.14)`，hover `.26`
- [ ] splitpanes 线色改用 `var(--color-line)`
- 验证：`pnpm dev` 页面不报错，未改造页面观感基本不变（token 只新增）。
- 回滚点：`git checkout -- src/assets/main.css`

## 阶段 2 · naive-ui 统一（`App.vue`）

- [ ] `Common`：`fontFamily`、`fontSize: 13px`、`borderRadius: 8px`、
      `primaryColor: #3b82f6`、`textColorBase: #262626`、`boxShadow1/2/3`。
- [ ] `Input` / `Select`：`borderRadius: 8px`、`heightMedium: 34px`、
      `heightSmall: 30px`、边框 `rgba(17,24,39,.10)`、focus `border: #3b82f6`。
- [ ] `Button`：`borderRadius: 8px`、字号/高度与 Input 对齐。
- [ ] `Dropdown` / `Popover` / `Tooltip`：`borderRadius: 10px`、`boxShadow` 用 elev-2/3。
- [ ] `Dialog` / `Message`：保留黑白语义色，圆角 12、阴影 elev-3。
- [ ] 根容器 `bg-white` → `bg-surface-app`。
- 验证：设置页 Select/Input 与手写输入框高度、圆角一致；对话框/下拉不出现直角白边。
- 回滚点：`git checkout -- src/App.vue`

## 阶段 3 · 侧栏（P0）

- [ ] `SidebarPanel.vue`
  - 工具条图标按钮：`h-7 w-7` → `h-7 w-7`（保持）+ `rounded-lg` + `hover:bg-surface-hover`
  - 功能导航：行高 34、`text-body`、选中 `bg-surface-active font-medium`
  - 分组标题：`text-caption font-medium text-neutral-500`（含轻微字距）
  - 文件夹行：`text-body-sm`；计数 `text-caption tnum`
  - 底部状态条：`text-caption`
  - 侧栏底色 `bg-surface-panel`，右边线 `border-line-subtle`
- [ ] `SessionItem.vue`：行高 32–34、`text-body`；时间 `text-caption tnum`；
      重命名输入 `rounded-lg` + 焦点环。
- 验证：侧栏在 200 / 280 / 480px 宽度下不截断、不抖动；hover/选中层次清晰。
- 回滚点：`git checkout -- src/views/coding/components/SidebarPanel.vue src/views/coding/components/SessionItem.vue`

## 阶段 4 · 设置页（P0）

- [ ] `SettingsView.vue`：顶栏 48、标题 `text-title`、底色 `surface-app`。
- [ ] `SettingsMenu.vue`：宽 176、行高 32、`text-body`、选中 `bg-surface-active`。
- [ ] `AgentManageView.vue`：左列 `surface-panel`、宽 264；分区标题 `text-caption`。
- [ ] `AgentListItem.vue`：行高 36、圆角 8、选中/悬停分层。
- [ ] 详情卡片组（`OpencodeDetail` / `EngineDetail` / `LightrAgentDetail` /
      `ModelConfigCard` / `PermissionCard` / `PrecheckPanel`）：
      统一卡片壳 `rounded-card border border-line-subtle bg-surface-raised shadow-elev-1`；
      卡片标题 `text-title-sm font-semibold`；说明 `text-caption`/`text-body-sm`。
- 验证：与实际截图逐项比对——标题层级、行高、卡片间距、输入框一致性。
- 回滚点：`git checkout -- src/views/settings/`

## 阶段 5 · 工作区与首页（P1）

- [ ] `TopBar.vue` / `SessionTabs.vue`：高度 40、`text-body`、激活标签白底 + 上圆角 10。
- [ ] `CodingWorkspace.vue` 空状态：`text-display` + `text-body-sm`。
- [ ] `ConversationView.vue` / `MessageItem.vue`：正文 `text-body`、行高 1.65。
- [ ] `MessageComposer.vue`：输入框 `rounded-xl` + `shadow-elev-1` + 焦点环。
- [ ] `HomeView.vue`：Hero `text-hero`；卡片 `rounded-card shadow-elev-1`，
      hover `shadow-elev-2 border-line-strong`。
- 验证：会话流可读性提升；输入框与右侧面板对齐；首页不显空旷。
- 回滚点：`git checkout -- src/views/coding/ src/views/HomeView.vue`

## 阶段 6 · 规范同步与收尾

- [ ] 更新 `.trellis/spec/frontend/ui-style.md`：
  - Typography 章节改为语义字号阶 + 字体栈
  - Color 章节加入表面/边线 token 与对比度规则
  - Shape 章节加入三级阴影、圆角阶、行高节奏
  - naive-ui 边界改为「App.vue 统一 themeOverrides」
- [ ] 全量回归：`pnpm build`。
- [ ] 逐屏截图与基线对比（侧栏、Agent 管理、MCP、Skills、空状态、会话页、首页）。
- [ ] 检查无 `neutral-400` 承载正文/时间戳的残留（范围内文件）。
- 回滚点：整体 revert 本次提交。

## 评审门

- 阶段 1–2 完成后先看一眼全局效果，确认阴影/字号方向正确，再进入组件迁移。
- 阶段 4 完成后逐屏核对设置页（截图中反馈最集中的页面）。
- 阶段 6 前必须 `pnpm build` 通过。
