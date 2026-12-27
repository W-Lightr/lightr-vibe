# 实施计划

- [x] 先固化手动插入、单页 AI 配图和整套授权检索的回归测试。核对图片工作室可用渠道、图库范围、作业状态与取消接口。
- [x] 接入对话素材选择、按页需求和来源授权。覆盖所有来源关闭与生图未配置场景。
- [x] 增加指定页图片工具、撤销与并发冲突保护，禁止为插入单图替换整套文稿。
- [x] 接入图库、检索、生图与 SVG，复用样页素材。验证安全边界、署名、去重、暂停恢复及导出。
- [x] 运行 pnpm build、cargo test --manifest-path src-tauri/Cargo.toml slide --lib、node --test tests/slideQc.test.mjs。启动 Vite 后运行 node tests/slideCreationBrowser.mjs <端口> 和 node tests/officeSlideBrowser.mjs <端口>。真实桌面端渠道与 PowerPoint 复开另行验证。

优先保护 src-tauri/src/office.rs 与 SlideEditor.vue 的局部提交和历史逻辑。先以模拟渠道验证，避免测试发起计费请求。评审后才进入实现。

## 本次验证记录
- 实际使用 Edge 挂载 Vue 编辑器。在模拟图片工作室、联网和 Tauri 通道下，检查默认 SVG、样图复用、逐页写入、增删替换、授权及失败回退。导出真实 PPTX 字节并检查图片节点和备注。
- 演示插画示例见 [六个场景](research/visual-examples.png)。模板缩略图使用本地安全 SVG，编辑器中为独立 PNG 图片，文字和形状独立可编辑。
- AI 生图使用图片工作室默认启用渠道。图库是本机工作室历史作品。未发起外部计费请求，未连接真实图库或启动 PowerPoint 桌面版。
- pnpm build、cargo check --manifest-path src-tauri/Cargo.toml --bin lightr-office-mcp、5 项 Rust 幻灯片测试、2 项排版测试及 4 个浏览器脚本通过。撤销冲突测试确认保留其他页修改。
