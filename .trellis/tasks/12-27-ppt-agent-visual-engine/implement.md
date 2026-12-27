# 实施顺序

- [x] 固化 b999c04 基线。用成稿续写、插页、重开和局部重设计建立失败用例，记录普通编辑与创作请求的实际分流。
- [x] 先统一续写与首次生成入口，补文稿级设计状态、Rust 插入和撤销测试，覆盖重试和手工修改冲突。
- [x] 引入可追溯的 ppt-master 资源包、风格及布局索引。用真实 SVG 做解析和预览样例，检查许可与打包路径。
- [x] 实现逐页视觉规划、原生对象转换和来源授权。覆盖无网、图库无匹配、禁用付费生图、复杂图形与无效输入。
- [x] 接入单页及整套审查。保存改造前后缩略图、PPTX 重开、可编辑性和降级记录，再切换默认入口。

## 验证
运行 pnpm build、cargo test --manifest-path src-tauri/Cargo.toml slide --lib、cargo check --manifest-path src-tauri/Cargo.toml --bin lightr-office-mcp 和 node --test tests/slideQc.test.mjs。Vite 启动后运行 tests 下的 slideCreationBrowser、slideMediaBrowser、slideIllustrationBrowser、officeSlideBrowser 四个 mjs 脚本并传入端口。新增续写路由、模板来源、SVG 限制和导出回归。真实桌面模型、打包后 IPC 和 PowerPoint 实机验证仍待补测。

## 实施前
基于已提交版本工作，核对任务分支和依赖。优先保护 useSlideCreation、SlideEditor、office.rs 的单页写入路径。评审通过后才启动。
