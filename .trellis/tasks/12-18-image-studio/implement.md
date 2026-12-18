# AI 生图工作台、广场与 Agent 工具实施计划

启动前核对父任务最新审批、子任务依赖和工作区状态。

- [x] 按渠道、工作台、Agent 的顺序实施。先验证渠道及本地存储契约，再分别通过界面和工具验收。父任务负责最终集成。
- [x] 用模拟渠道跑通设置 → 生成 → 广场 → 复用 → 编辑。关闭窗口、重启应用、移除原渠道，检查作品独立性。
- [x] 从同一会话切换三种权限，核对实际 HTTP 请求次数、任务数、作品数和工具回执。检查旧会话和无头调用。
- [x] 执行 pnpm build、cargo check --manifest-path src-tauri/Cargo.toml --all-targets、cargo test --manifest-path src-tauri/Cargo.toml 与 pnpm build:tauri。记录平台、未覆盖项和真实付费验证情况。
- [x] 回归工具箱、设置深链、既有 MCP 与 Office。发布异常先关闭新增入口和工具注册，不清除历史。

## Final Status

- 2026-12-18: Integrated implementation and full-scope verification passed. The user approved committing and archiving the image-studio task tree.
