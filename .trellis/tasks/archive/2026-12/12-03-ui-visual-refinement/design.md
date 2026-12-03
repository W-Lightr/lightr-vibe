# 设计：界面视觉系统重构

## 1. 设计原则

1. **一套 token，处处消费**：颜色、字号、阴影、圆角统一在 `main.css` 定义，
   组件只使用语义化工具类，不再散落硬编码。
2. **层次靠三层表面 + 两级阴影**：不做玻璃拟态、不做重阴影，保持桌面工具的克制感。
3. **排版优先于装饰**：先解决字号阶、字重、字距、行高与对齐，再谈阴影。
4. **保持信息密度**：行高、间距只做小幅调整，不把工作区做成大留白页面。
5. **可回滚**：改动集中在 CSS token、naive-ui themeOverrides 与组件 class，
   不触碰业务逻辑，回滚即整体 revert。

## 2. Token 定义

### 2.1 字体

```css
--font-sans: "Inter Variable", "Noto Sans SC Variable", "Segoe UI Variable Text",
  "Segoe UI", -apple-system, BlinkMacSystemFont, "PingFang SC",
  "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei",
  "Noto Sans SC", system-ui, sans-serif;
--font-mono: "JetBrains Mono Variable", "Cascadia Code", "Cascadia Mono",
  ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
```

通过 `@fontsource-variable/*` 本地内置（`src/main.ts` 引入），运行时不联网；
打包后字体约 4.6MB（Noto Sans SC 按 unicode-range 分片）。
保留系统栈作为首屏与缺字回退。
全局 `-webkit-font-smoothing: antialiased`、`font-synthesis: none`。

### 2.2 字号阶（Tailwind `@theme` 自定义 `--text-*`）

| 语义 token | 字号 | 行高 | 字距 | 典型用途 |
|---|---|---|---|---|
| `text-micro` | 11px | 15px | .01em | 角标、快捷键、极次要元数据 |
| `text-caption` | 12px | 17px | .01em | 分组标题、时间、计数、卡片说明 |
| `text-body-sm` | 13px | 20px | 0 | 表单标签、次要正文 |
| `text-body` | 14px | 22px | 0 | 正文、列表行、菜单项 |
| `text-body-lg` | 15px | 24px | 0 | 侧栏导航/会话、对话正文、输入框 |
| `text-title-sm` | 15px | 22px | 0 | 卡片标题、区块标题（weight 600） |
| `text-title` | 16px | 24px | 0 | 页面/面板标题（weight 600） |
| `text-display` | 20px | 28px | 0 | 空状态主标题、大数字 |
| `text-hero` | 28px | 36px | 0 | 首页 Hero |

> 中文排版硬约束：正文 ≥ 14px、行高 ≥ 1.5、**禁用负字距**、中文只用
> 400/500/600 三档字重（避免伪粗体发虚）。

- 数字、时间、计数统一加 `tabular-nums`（提供 `.tnum` 工具类）。
- `text-xs` / `text-sm` / `text-base` 保持 Tailwind 默认值不变，避免全站意外漂移；
  在范围内组件逐步迁移到语义 token。

### 2.3 颜色与表面

| Token | 值 | 用途 |
|---|---|---|
| `surface-app` | `#f7f7f9` | 窗口底色、设置内容区 |
| `surface-panel` | `#f1f1f4` | 侧栏、次级面板 |
| `surface-raised` | `#ffffff` | 卡片、输入框、浮层 |
| `surface-hover` | `rgba(17,24,39,.05)` | 行/按钮 hover 底色 |
| `surface-active` | `rgba(17,24,39,.085)` | 选中行底色 |
| `line-subtle` | `rgba(17,24,39,.06)` | 卡片/面板 1px 边线 |
| `line` | `rgba(17,24,39,.10)` | 输入框、分隔线 |
| `line-strong` | `rgba(17,24,39,.16)` | 悬浮/聚焦前的强调边线 |
| `focus-ring` | `rgba(59,130,246,.16)` | 3px 焦点外环 |
| `accent` | `#3b82f6` | 唯一主色（沿用 blue-500） |

文字层级沿用 Tailwind neutral，但收紧使用规则：

- 主文字 `neutral-800`；正文 `neutral-700`；
- 次要 `neutral-500`（对比度 4.74:1，满足 AA）；
- **`neutral-400` 仅用于图标/装饰，不再用于正文、时间戳等承载信息的文本**
  （#a3a3a3 对白底仅 2.4:1）。

### 2.4 阴影

| Token | 值 | 用途 |
|---|---|---|
| `shadow-elev-1` | `0 1px 2px rgba(16,24,40,.04), 0 1px 1px rgba(16,24,40,.03)` | 卡片、输入框 |
| `shadow-elev-2` | `0 4px 12px -2px rgba(16,24,40,.08), 0 2px 4px -2px rgba(16,24,40,.04)` | 下拉、悬浮菜单、Popover |
| `shadow-elev-3` | `0 16px 40px -12px rgba(16,24,40,.18), 0 6px 16px -8px rgba(16,24,40,.10)` | 对话框、确认层 |

### 2.5 圆角与间距

- 圆角：`rounded-md`(6) 微元素；`rounded-lg`(8) 控件/行；`rounded-card`(10) 卡片；
  `rounded-xl`(12) 浮层/对话框。
- 4px 网格：行高 30（密集）/ 34（导航）/ 36（主行）/ 40（工具栏）；
  卡片内边距 12–16；分组之间 12–16。
- 图标按钮统一 28×28、圆角 8；图标尺寸 16（默认）/14（密集）/12（最小）。

## 3. 实现分层

### 3.1 全局层

1. `src/assets/main.css`
   - `@theme` 中注册字体、字号阶、颜色、阴影、圆角 token；
   - `@layer base` 设置 html/body 字体、抗锯齿、背景、selection、全局焦点环；
   - 新增工具类 `.tnum`；滚动条颜色改为与新边框一致的透明度。
2. `src/App.vue`
   - `themeOverrides` 扩展 `Common`：`fontFamily`、`fontSize`、`borderRadius`、
     `primaryColor`、`boxShadow1/2`、`textColorBase` 等；
   - 为 `Input` / `Select` / `Button` / `Dropdown` / `Popover` / `Tooltip` / `Dialog`
     补齐圆角、边框、高度、阴影；
   - 根容器由 `bg-white` 改为 `bg-surface-app`。
3. `src/main.css` 中 splitpanes 分隔线 hover 保持蓝色，但线色改用 `line`。

### 3.2 组件层（按优先级）

**P0 侧栏**
- `SidebarPanel.vue`：工具条按钮 28×28 / 圆角 8 / hover `surface-hover`；
  导航行 34px、`text-body`、选中 `surface-active` + `font-medium`；
  分组标题 `text-caption` + `font-medium` + `neutral-500`；
  文件夹行 `text-body-sm`；右侧计数 `tnum`。
- `SessionItem.vue`：行高 32–34、`text-body`；时间 `text-caption` + `tnum`；
  重命名输入圆角 8 + 焦点环。

**P0 设置页**
- `SettingsView.vue`：顶栏高度 48，标题 `text-title`。
- `SettingsMenu.vue`：宽 176、行高 32、`text-body`；选中 `surface-active`；
  图标 `neutral-400`，禁用态 opacity 保持。
- `AgentManageView.vue`：左列宽 264，背景 `surface-panel`；
  分区标题 `text-caption`；详情区背景 `surface-app`。
- `AgentListItem.vue`：行高 36、圆角 8、选中 `surface-active`。
- `OpencodeDetail.vue`、`EngineDetail.vue`、`LightrAgentDetail.vue`、
  `ModelConfigCard.vue`、`PermissionCard.vue`、`PrecheckPanel.vue`：
  卡片 `surface-raised` + `line-subtle` + `shadow-elev-1` + `rounded-card`；
  卡片标题 `text-title-sm`；说明 `text-caption` / `text-body-sm`。
- `PermissionCard.vue` 的 NSelect 依赖全局 themeOverrides，不再单独覆盖。

**P1 工作区**
- `TopBar.vue`、`SessionTabs.vue`：高度统一 40；标签文字 `text-body`；
  激活标签白底 + 上圆角 10，非激活 `neutral-500`。
- `CodingWorkspace.vue` 空状态：`text-display` + `text-body-sm` 说明 + 按钮。
- `ConversationView.vue` / `MessageItem.vue` / `MessageComposer.vue`：
  消息正文 `text-body`、行高 1.65；代码 `font-mono`；输入框圆角 10 + 焦点环。

**P1 首页**
- `HomeView.vue`：Hero `text-hero`；功能卡片 `rounded-card` + `elev-1`，
  hover 时 `elev-2` + `border-line-strong`，去掉蓝色边框跳色（改为中性）。

## 4. 兼容与边界

- `@theme` 自定义 token 只新增、不覆盖 Tailwind 默认 `text-xs/sm/base`，
  避免未改造页面字号突然变化。
- naive-ui 的 themeOverrides 只在 `App.vue` 统一维护；组件内不再写
  `:deep(.n-*)` 覆盖，除非布局必需。
- 深色表面（xterm 终端、黑色主按钮）保持现状。
- 无边框窗口拖拽、`data-no-drag`、分栏拖拽逻辑完全不动。

## 5. 风险与对策

| 风险 | 对策 |
|---|---|
| 字号阶迁移遗漏，页面间不一致 | 按「页面类」逐屏核对：分组标题/列表行/卡片/输入框四类元素 |
| 阴影在浅色背景上过重或不可见 | 统一使用三级阴影 token，先在中性背景截图对比再定值 |
| naive-ui 换肤影响既有布局 | 只调圆角/边框/高度/字号，不改 padding 语义；逐屏回归 |
| 中文字体在 12px 下模糊 | 正文不低于 13px；11px 仅用于短标签与元数据 |
| 对比度不足 | 正文 `neutral-700`，次要 `neutral-500`，禁止 `neutral-400` 承载信息 |

## 6. 回滚

全部改动集中在样式与 class，无数据/接口变化。若出现不可接受的回归，
`git revert` 本次提交即可恢复原观感。
