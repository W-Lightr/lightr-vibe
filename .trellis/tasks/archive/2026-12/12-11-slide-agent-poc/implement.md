# Implement — Lightr Agent 演示文稿工具链 POC

## 执行顺序

1. **共享类型**
   - `src/types/office.ts` 增加 `SlideTextElement` / `SlidePage` / `SlideDeckSnapshot`。
   - SlideEditor 改用共享类型。

2. **Rust**
   - `office.rs` 增加 SlideDeckState / registry / commands。
   - `apply_slide_ops` 实现 set_active_slide / set_slide_text / set_slide_element / add_text / delete_text / add_slide / delete_slide / replace_deck。
   - `office::call_tool` 增加 slide_get / slide_apply_ops。
   - `mcp_servers_for()` 注入条件加 `has_active_slide_deck()`。
   - `lightr_office_mcp.rs` tools/list 增加两个工具。

3. **前端服务**
   - `officeService.ts` 增加 register/update/active/listen slide deck。
   - `useOfficeAgent(mode)` 支持 doc/slide system prompt。
   - `OfficeAiPanel` 增加 mode prop，演示模式真实对话。
   - `OfficeWorkspaceView` 演示模式渲染 OfficeAiPanel(mode='slide')。

4. **SlideEditor**
   - 使用共享类型。
   - watch slides/activeSlideId → 防抖同步 Rust。
   - onMounted 注册 deck；监听 office://slides 更新本地状态。
   - 卸载清理 listener。

5. **验证**
   - `cargo check`。
   - `cargo build --bin lightr-office-mcp` + tools/list。
   - `pnpm build`。
   - Tauri 实机：演示模式让 Agent 改标题/加文本，画布更新。

## 关键文件

- `src-tauri/src/office.rs`
- `src-tauri/src/bin/lightr_office_mcp.rs`
- `src-tauri/src/acp.rs`
- `src/services/officeService.ts`
- `src/composables/useOfficeAgent.ts`
- `src/views/office/components/OfficeAiPanel.vue`
- `src/views/office/components/SlideEditor.vue`
- `src/views/office/OfficeWorkspaceView.vue`
- `src/types/office.ts`

## 验证结果

- `cargo check` / `pnpm build`：通过。
- `lightr-office-mcp` tools/list：包含 `slide_get` / `slide_apply_ops`。
- **Tauri 实机（WebView2 CDP）**：演示模式发送「把标题改成 2026 产品路线图，并新增一页要点页，写三条要点」，Agent 调用 slide 工具，标题更新、第 2 页出现三条要点，画布与页数（2 页）同步更新。
- 导出修复：WebView2 不触发 `<a download>`；新增 `fs_write_binary` + `dialog:allow-save`，Tauri 走保存对话框 + Rust 原子写，浏览器保留 Blob 下载。`fs_write_binary` 已实测写入成功。
- 未验证：原生保存对话框的人工点击流程（需要 GUI 交互）；Word/Excel/PPT 导出均复用同一 `saveBlob`。

## 回滚点

- 移除 slide registry/工具与前端同步，恢复演示 AI 占位。
- 不影响 Word/Excel。
