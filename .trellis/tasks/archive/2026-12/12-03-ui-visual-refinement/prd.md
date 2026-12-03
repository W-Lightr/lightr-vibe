# 界面视觉系统重构：字体 / 层次 / 尺寸

## Goal

把当前「小字号 + 无阴影 + 纯灰度分层」的平铺式界面，升级为一套有明确排版层级、
表面分层与轻微立体感的桌面工具视觉系统（方向：精工中性 / Linear·Raycast 风）。
成果要可复用、可维护：token 定义在全局，组件只消费 token，而不是继续散落
`text-[13px]`、`bg-neutral-200/70` 这类一次性写法。

## Background

- 现有规范 `.trellis/spec/frontend/ui-style.md` 明确要求「小字号、几乎无阴影、
  层次只靠灰度 + 1px 边框」。这解释了用户反馈的「简陋」：没有字体族/字重/字距
  层级，没有阴影层次，字号集中在 10–13px，视觉重心平。
- 字体完全依赖浏览器默认 `font-sans`；Windows 上中文落在 Microsoft YaHei，
  Latin 落在 Segoe UI，缺少字体回退顺序和渲染优化（抗锯齿、字距、数字对齐）。
- naive-ui 除对话框/消息外完全未换肤，Select / Input / Popover 的圆角、边框、
  高度、字号与手写组件不一致，设置页尤其明显。
- 用户已确认方向：**精工中性**（保持黑白灰基调，不做暖色/玻璃拟态/大圆角卡片化）。

## Requirements

### R1 · 全局排版系统

- 定义 `--font-sans` / `--font-mono` 字体栈：Latin 优先 Inter，中文优先
  Noto Sans SC，代码使用 JetBrains Mono；字体通过 `@fontsource-variable/*`
  本地内置，运行时不联网。
- 定义语义字号阶（micro 10 / caption 11 / body-sm 12 / body 13 / title-sm 14 /
  title 15 / display 20），每级带配套 line-height 与 letter-spacing。
- 全局启用 `-webkit-font-smoothing: antialiased`、`font-synthesis: none`、
  中英文混排间距优化；数字场景（时间、计数、用量）使用 `tabular-nums`。
- 建立字重约定：正文 400，强调/选中 500，区块标题 600，页面标题 650。

### R2 · 表面分层与深度

- 定义三级表面 token：`surface-app`（窗口底）、`surface-panel`（侧栏/次级面板）、
  `surface-raised`（卡片/浮层）。
- 定义边框 token：`border-subtle` / `border-default` / `border-strong`，
  取代散落的 `border-neutral-200/300`。
- 定义三级高度：`elevation-1`（卡片）、`elevation-2`（悬浮菜单/下拉）、
  `elevation-3`（弹窗/确认层），均为极轻、低不透明度阴影。
- 焦点态统一为「边框变蓝 + 3px 低透明度外环」，不再只用 `focus:border-blue-400`。

### R3 · 尺寸与间距节奏

- 统一 4px 网格：行高 28 / 32 / 34 / 36，图标按钮 28，卡片内边距 12/16。
- 圆角阶：6（微元素）/ 8（控件、行）/ 10（卡片）/ 12（弹窗、浮层）。
- 侧栏、设置页、会话区使用同一套行高与水平内边距，消除当前 9/7/8 混用。

### R4 · naive-ui 外观统一

- 扩展 `App.vue` 的 `themeOverrides`：Common（字体、字号、圆角、焦点环）、
  Input / Select / Button / Dropdown / Popover / Tooltip / Dialog，
  使表单控件的圆角、边框、高度、字号与本项目手写组件一致。
- 保持主色仍为 `blue-500`，警示/成功色仅保留语义用途。

### R5 · 关键界面落地

至少覆盖截图中出现及核心使用路径：

1. 侧栏：顶部工具条、功能导航、分组标题、文件夹行、会话行、底部状态条。
2. 设置页：顶栏、左侧菜单、Agent 列表、详情卡片、表单控件、权限网格。
3. 工作区：标签条、顶栏、空状态、会话消息区、输入框。
4. 首页：Hero 与功能卡片。

### R6 · 规范同步

- 更新 `.trellis/spec/frontend/ui-style.md`：新的字体、颜色、表面、阴影、
  尺寸、naive-ui 边界四项约定；删除「几乎无阴影」「不通过 themeOverrides 换肤」
  等与新方向冲突的条款。

### R7 · 窗口圆角与轮廓

- 主窗口与独立设置窗口在 Windows 11 使用系统圆角（DWM `DWMWCP_ROUND`），
  并启用 DWM 阴影，让无边框窗口在浅色桌面上也有清晰轮廓。
- 主窗口在 Rust `setup` 中应用；JS 创建的设置窗口在 `tauri://created`
  后调用 `window_apply_rounded` 命令应用。
- 最大化时遵循 Windows 原生行为（方角），不在 Web 层强行圆角。

### R8 · 用户消息快捷操作

- 鼠标悬浮用户消息时，在消息气泡下方（右对齐）显示「复制 / 编辑」两个图标按钮。
- 复制：把用户消息原文写入剪贴板，1.5s 内显示对勾反馈。
- 编辑：气泡内切换为 textarea；`Ctrl/⌘ + Enter` 或「保存并发送」提交，
  `Esc` 或「取消」退出。
- 提交后删除该用户消息及其后的全部对话，并以新内容重新请求模型；
  若该消息之后仍有内容，编辑态内明确提示将删除的消息条数。
- 生成中禁用编辑（保留复制）；引擎不可用时不截断对话，编辑框保持打开。

## Constraints

- 只做视觉层改造，不改任何业务逻辑、状态管理、路由或数据契约。
- 保持现有信息密度，不把界面做成大留白的营销页。
- 不引入新的 UI 框架或图标库；不引入需要联网下载的字体（离线桌面应用）。
- 全部用户可见文案仍为中文。
- 原有交互（拖拽区 `data-drag-region`、`data-no-drag`、窗口三键、分栏拖拽）不得回退。

## Acceptance Criteria

- [x] `pnpm build`（`vue-tsc --noEmit && vite build`）通过，无新增类型错误。
- [x] 全局 token 在 `src/assets/main.css` 中以 `@theme` / `:root` 定义，
      主界面组件不再新写散落的 `text-[13px]`、`border-neutral-200` 等硬编码。
- [x] 侧栏、设置页、工作区、首页四处视觉层级一致：同一元素类别（分组标题、
      列表行、卡片、输入框）在不同页面字号/行高/圆角一致。
- [x] 正文与次要文字对比度达到 WCAG AA（小字 ≥ 4.5:1）；`text-neutral-400`
      不再用于承载信息的正文/时间戳。
- [x] 卡片有 `elevation-1`、浮层有 `elevation-2/3`，层级在浅色背景上可辨但不抢眼。
- [x] naive-ui 的 Select / Input 与手写输入框在高度、圆角、边框、焦点态上一致。
- [x] 桌面端 `pnpm dev:tauri` 或 `pnpm dev` 下逐屏截图核对，无布局跳动、
      无文字截断回归、无滚动条样式冲突。
- [x] `ui-style.md` 已更新，且与实现一致。
- [x] Windows 11 下主窗口与设置窗口为系统圆角，外侧可见柔和阴影轮廓；
      `cargo check` 与 `pnpm build` 均通过。
- [x] 用户消息悬浮可见复制/编辑；复制内容与原文一致；编辑提交后旧消息及
      其后对话被移除，新消息成功发出并收到回复。

## Notes

- 任务为视觉重构，不涉及数据迁移；回滚方式为整体回退本次提交。
- 若某页改造量过大，可保留原结构，仅套用 token；不要求一次性重排所有页面。
