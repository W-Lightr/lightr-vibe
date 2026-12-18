# Agent 生图工具实施计划

启动前核对父任务最新审批、子任务依赖和工作区状态。

- [x] 接入 MCP 二进制、工具定义、桥接分派、连接清理及会话权限同步。
- [x] 更新 Cargo.toml、tauri-dev.bat、prepare-tauri-build.mjs 和打包配置；验证 Windows 与其余目标的伴生程序定位规则。
- [x] 增加握手、工具枚举、中文参数、权限切换、跨连接、拒绝及成功路径的冒烟测试。执行 cargo check --manifest-path src-tauri/Cargo.toml --all-targets、cargo test --manifest-path src-tauri/Cargo.toml 和 pnpm build:tauri。
- [x] 回归已有 MCP 和审批卡。遇到权限异常先停用新增工具注册，保留工作台。
- [x] 增加共享尺寸解析与边界测试，开放工作台 2K、4K、自定义宽高和比例换算，并同步 MCP Schema。
- [x] 增加 `acp://image-result` 事件、工具卡作品字段与图片预览，覆盖事件早到、文本回执回退和过程折叠场景。
- [x] 运行 `pnpm build`、Rust 库测试、all-targets check、浏览器冒烟、MCP debug/release handshake 与 `git diff --check`。

## Final Status

- 2026-12-18: Debug and release MCP handshakes, permission routing, Agent tool setting recovery, Rust tests, all-target checks, and package companion presence are verified. The setting is recovered after browser refresh.
- 2026-12-18: `pnpm build`, 426 Rust library tests, all-target checks in `target/codex-check`, image permission tests, full browser smoke, both MCP handshakes, and `git diff --check` passed. The default target directory was locked by the running development app, so all-target checks and the full test binary used the isolated target directory.
