# Implement — AI Office 文档创作入口与工作区

## 执行顺序

1. **类型与窗口工具**
   - 新增 `src/types/office.ts`：`OfficeMode = 'doc' | 'sheet' | 'slide'`。
   - 新增 `src/utils/officeWindow.ts`：仿 `settingsWindow.ts`，单例 `office-window`，并发去重，`window_apply_rounded`。

2. **路由**
   - `src/router/index.ts` 新增：
     - `/office-window` → `OfficeWorkspaceView`
     - `/office` → `OfficeWorkspaceView`（浏览器回退）

3. **首页入口**
   - `src/views/HomeView.vue`：
     - 引入 `FileText` 图标与 `openOfficeWindow`
     - `FeatureEntry` 增加可选 `openWindow?: () => Promise<boolean>`
     - 新增「文档创作」卡片，`route: '/office'`，`openWindow: openOfficeWindow`
     - 点击逻辑：优先 `openWindow`，成功则 return；失败/非 Tauri 回退 `router.push(route)`

4. **Office 工作区**
   - 新增 `src/views/office/OfficeWorkspaceView.vue`：
     - 顶部窗口栏（drag region + 设置/最小化/最大化/关闭）
     - 左侧 `OfficeSidebar`
     - 主区域按 `mode` 渲染 `WordEditor` 或 `OfficeComingSoon`
     - 右侧 `OfficeAiPanel`
   - 新增 `src/views/office/components/OfficeSidebar.vue`：
     - 文档 / 表格 / 演示三项
     - active 使用 `surface-active` + `font-medium`
   - 新增 `src/views/office/components/WordEditor.vue`：
     - 标题 input
     - 工具栏按钮（lucide 图标 + title）
     - contenteditable 编辑区
     - 字数统计 + 保存状态
     - localStorage 草稿恢复/防抖保存
   - 新增 `src/views/office/components/OfficeAiPanel.vue`：
     - Lightr Agent 标题、状态徽标
     - 快捷动作 chips
     - textarea + 发送按钮
     - 发送时 toast「Office 工具尚未接入，下一阶段连接 Lightr Agent」
   - 新增 `src/views/office/components/OfficeComingSoon.vue`：
     - 表格/演示空状态，说明下一阶段接入

5. **验证**
   - `pnpm build`（vue-tsc + vite build）必须通过。
   - 浏览器手动验证：首页卡片 → `/office` → 切换三种模式 → 文档编辑/格式/字数/刷新恢复。
   - Tauri 手动验证（如环境允许）：首页卡片 → 独立窗口 → 再次点击聚焦 → 窗口三键 → 关闭重开草稿恢复。

## 关键文件

- `src/views/HomeView.vue`
- `src/utils/officeWindow.ts`
- `src/router/index.ts`
- `src/types/office.ts`
- `src/views/office/OfficeWorkspaceView.vue`
- `src/views/office/components/OfficeSidebar.vue`
- `src/views/office/components/WordEditor.vue`
- `src/views/office/components/OfficeAiPanel.vue`
- `src/views/office/components/OfficeComingSoon.vue`

## 回滚点

- 首页入口与路由是独立增量；回滚时移除卡片、`officeWindow.ts` 与两条路由即可。
- Office 视图与组件目录整体可删除，不影响现有编码工作区。
- 不涉及 Rust / Tauri 配置变更，回滚无后端风险。

## 验证结果

- `pnpm build`：通过（vue-tsc + vite build）。
- 浏览器手动验证：首页「文档创作」卡片 → `/office` → 文档编辑 → H1 格式 → 字数统计 → 刷新恢复草稿 → 表格占位 → AI 面板提示，均正常。
- Tauri 实机验证：待执行 `pnpm dev:tauri`，确认独立窗口创建/聚焦、拖拽、三键、关闭重开草稿恢复。已补 `src-tauri/capabilities/office.json`，否则运行时创建的 `office-window` 不会匹配任何 capability，拖拽与三键会被拒绝。

## 后续阶段（不在本任务实现）

1. Tiptap Vue 3 替换 contenteditable，接入真实富文本能力。
2. Univer Sheets / Vue-Konva 分别实现表格与演示编辑器。
3. 新增 `lightr-office` 伴生 MCP，把 Office 工具暴露给 Lightr Agent。
4. 接入 GenOffice CLI/engine 或自研文档引擎，支持 docx/xlsx/pptx 导入导出。
5. Office 页签与项目文件树、版本、预览联动。
