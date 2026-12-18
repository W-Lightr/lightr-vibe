# OpenAI Images 渠道与本地生图服务实施计划

启动前核对父任务最新审批、子任务依赖和工作区状态。

- [x] 核对设置路由和跨窗口通信，建立配置、凭据、任务、作品的类型和持久化测试。
- [x] 实现 Rust 请求适配、取消与脱敏错误映射，注册命令及浏览器模拟服务，再完成设置表单。
- [x] 使用本地 HTTP 测试夹具验证请求体、失败分支、下载边界、脱敏与磁盘恢复。执行 cargo test --manifest-path src-tauri/Cargo.toml 和 pnpm build。
- [x] 复核 lib.rs 命令注册与配置写入。回退时仅撤销新增设置入口和命令，保留现有数据。

## Final Status

- 2026-12-18: OpenAI Images and compatible-channel implementation passed Rust and browser checks. No real paid provider request was made. Auto, 1K, 2K, 4K, and custom dimensions are validated in the shared service, and custom values default to 16-pixel alignment in the workbench.
