# 生图工作台与生图广场实施计划

启动前核对父任务最新审批、子任务依赖和工作区状态。

- [x] 接通 catalog.ts、workbenchWindow.ts、路由和设置跳转，验证主窗口及独立窗口发起导航。
- [x] 按空态、编辑、生成中、完成、部分失败、取消与错误完成工作台，再接入广场及详情操作。
- [x] 执行 pnpm build；通过 pnpm dev 验证浏览器模拟态和桌面实际文件流程。检查两种主题、宽窄窗口、键盘操作和多页历史。
- [x] 回归工具箱其他入口和懒加载，必要时撤回导航 target 并保留后台任务及历史。

## Final Status

- 2026-12-18: Studio, gallery, preview zoom, responsive layout, and browser fallback are verified. Tauri standalone-window routing and guard code are tested; a native window was not visually captured in this run.
