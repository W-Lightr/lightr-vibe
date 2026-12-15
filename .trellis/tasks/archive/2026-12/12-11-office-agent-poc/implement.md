# Implement — Lightr Agent Office 工具链 POC

## 执行顺序

1. **Rust 文档注册表**
   - 新增 `src-tauri/src/office.rs`。
   - `OfficeDocumentState` + `DOCS` / `ACTIVE_DOC`。
   - `office_doc_register` / `office_doc_update` / `office_doc_active` / `office_doc_apply_ops`。
   - `apply_ops`：set_title / replace_document / append|insert_paragraph / replace_paragraph / replace_text。
   - `office::call_tool` 返回 MCP result 形状。

2. **伴生 MCP**
   - 新增 `src-tauri/src/bin/lightr_office_mcp.rs`。
   - tools：`office_get_document` / `office_apply_ops`。
   - loopback socket + token + conn-id 透传。

3. **Bridge / 注入**
   - `CompanionKind::Office`、token 登记/注销、classify、dispatch。
   - `acp.rs` 新增 `office_bin_path` / `builtin_office_server`。
   - `mcp_servers_for()` 仅在 `engine == LightrAgent && office::has_active_document()` 时注入。
   - `Cargo.toml` 新增 bin；`prepare-tauri-build.mjs` / `tauri-dev.bat` 同步构建。

4. **前端桥**
   - `src/services/officeService.ts`：register/update/active/listen。
   - `WordEditor.vue`：
     - `onCreate` 注册文档；
     - `persistDraft` 同步 update；
     - 监听 `office://document` → `setContent(..., { emitUpdate: false })` → `persistDraft()`。
   - `src/composables/useOfficeAgent.ts`：独立 ACP 会话、流式文本、tool 状态、停止。
   - `OfficeAiPanel.vue`：真实对话、快捷指令、发送门禁、桌面端提示。

5. **验证**
   - `cargo check --manifest-path src-tauri/Cargo.toml`。
   - `cargo build --bin lightr-office-mcp`。
   - stdio 握手 + tools/list 测试。
   - `pnpm exec vue-tsc --noEmit` / `pnpm build`。
   - 浏览器验证 AI 面板占位/禁用状态。

## 关键文件

- `src-tauri/src/office.rs`
- `src-tauri/src/bin/lightr_office_mcp.rs`
- `src-tauri/src/acp/companion_bridge.rs`
- `src-tauri/src/acp.rs`
- `src-tauri/src/lib.rs`
- `src-tauri/Cargo.toml`
- `src/services/officeService.ts`
- `src/composables/useOfficeAgent.ts`
- `src/views/office/components/WordEditor.vue`
- `src/views/office/components/OfficeAiPanel.vue`
- `src/views/office/components/OfficeSidebar.vue`

## 验证结果

- `cargo check`：通过（仅既有 `write_runtime_config_for` dead_code warning）。
- `cargo build --bin lightr-office-mcp`：通过。
- MCP stdio：initialize / tools/list 返回 `lightr-office` 与两个工具。
- `pnpm exec vue-tsc --noEmit`：通过。
- `pnpm build`：通过。
- 浏览器：AI 面板显示「浏览器预览不启动 Agent」、发送禁用；编辑器正常。
- **Tauri 实机验证（通过 WebView2 CDP 驱动真实窗口）**：
  - 首页打开「文档创作」独立窗口。
  - 文档写入两段中文，AI 面板发送「把第二段改得更简洁」。
  - Lightr Agent 读取当前文档并调用 `office_apply_ops`，第二段从「成本也上升了，利润率有所下降」变为「成本上升，利润率下降」。
  - 编辑器实时更新，状态回到「就绪」。
  - 同时验证了 Agent 生成大纲并插入文档。
- 修复：Office 新 WebView 首次 setup 可能早于 Tauri internals 注入，`isDesktop` 改为挂载后再次确认。

## 验证结果（补充）

- `cargo test --lib office::` 在本机测试运行器下无法启动测试 exe（0xC0000139，外部 manifest 未生效），属于现有测试环境问题；`cargo check` 与测试代码编译通过。
- MCP stdio 握手与 `tools/list` 已实测。
- 浏览器 AI 面板已实测：显示桌面端提示、发送按钮禁用、编辑器正常。
- 桌面端 Lightr Agent 实际 tools/call 需要配置 provider/model 的 Tauri 环境，待实机验收。

## 回滚点

- 移除 `office` 模块、`lightr-office-mcp` bin、bridge kind、acp 注入即可回到上一阶段。
- 前端可恢复 OfficeAiPanel 占位；WordEditor 的注册/监听是增量。
- 不涉及 GenOffice 或外部依赖。
