# 执行与验证

1. 用户批准后再启动任务。确认主分支基线，按职责将工作交给 OpenCode，保留现有修改。
2. R1–R2 改 UpdatePanel、TopBar 及对应测试。模拟可用、稍后、重新打开、未知进度、签名验证、就绪和失败。核对浅色、深色、窄窗口下位置和防重复下载。
3. R3–R5 实现主进程托盘、偏好和退出协调，接入主界面选择框及设置。重点审查 src-tauri/src/lib.rs 的独立窗口销毁分支和退出钩子，防止重复弹窗、误退和后台窗口无法找回。
4. 运行 pnpm build、node --test tests/updateRestart.test.mjs tests/updaterRelease.test.mjs、新增交互测试和 cargo test --manifest-path src-tauri/Cargo.toml --lib。检查 git diff --check。
5. 用隔离桌面实例验收两种记忆选择跨重启、取消与恢复询问、托盘右键退出、独立窗口关闭、Office 未保存和升级重启。无法执行的实机项分别注明，不对用户运行中的实例执行退出或安装。
