# 实施顺序

- [ ] 评审后启动，记录构建、现有浏览器及 Rust 测试基线。核对草稿存储、ACP 事件与 MCP 请求能否携带文档身份。
- [x] R1–R2 实现阶段与版本校验、可恢复草稿、对话卡片和大纲增量工具。验证局部修改、过期确认及新建和普通编辑分流。
- [x] R3–R4 将模板目录与页面布局分离，加入推荐、换批、自定义、规范确认与临时样页。验证模板预览与实页的字体、色彩和布局一致。
- [ ] R5 扩展 Rust 操作与撤销，接入编辑器逐页刷新。模拟提交成功但回执丢失、暂停重开、手改冲突及双窗口并发。
- [ ] R6 接入规则和视觉审查，验证无图、无视觉能力、长中文及数据页。跑全链路后下线旧向导入口，回归 Word、表格、历史演示及导出。

## 验证
- pnpm build
- cargo test --manifest-path src-tauri/Cargo.toml slide
- pnpm dev 启动后运行 node tests/officeSlideBrowser.mjs <实际端口>。扩充浏览器测试，用模拟事件覆盖确认和回退。
- 桌面端实测 ACP 与 MCP 联动，分别生成短演示和多章节演示，核对关闭恢复、撤销及导出文件。浏览器模拟无法代替此项。

## 风险点
OfficeAiPanel.vue 为多模式共用入口，限制改动范围。SlideEditor.vue 的旧整套替换逻辑与新提交路径不得同时生效。office.rs 出现跨文档或撤销异常时停用新操作并保留草稿。

## 2026-12-27 验证记录

- 已通过 pnpm build、cargo test --manifest-path src-tauri/Cargo.toml slide --lib（3 项）、node --test tests/slideQc.test.mjs（2 项）、officeSlideBrowser.mjs 与 slideCreationBrowser.mjs。
- Edge 测试挂载真实 SlideEditor 和 OfficeAiPanel，替代模型返回值及 Tauri IPC，验证输入、确认、模板预览、逐页写入、草稿和恢复。另在 Rust 单测验证快照冲突和重复提交。
- 实现采用内置模型补全和带 expectedSlides 的文档桥接执行生成，成稿编辑继续走 ACP/MCP。仅在用户明确开启时检索公共图片。非空画布先备份原稿。视觉能力当前只有规则检查。
- 尚未验证真实桌面模型、并发双窗口、导出后在 PowerPoint 中重开，以及 Word 和表格完整交互。导入文件需要主动导出，不提供与工作台草稿相同的断点恢复。
