# Word 页对齐 GenOffice 骨架

## Goal

以 `D:\Code\Rust\genoffice`（apps/docs + packages/ui）为准，修正 Word 编辑页的布局
与可见功能：功能区骨架、AI 面板、纸张画布、状态栏。

## 参考实现

- `apps/docs/src/renderer/components/Ribbon.tsx`：标签行、快速访问区、文件菜单。
- `apps/docs/src/renderer/styles.css`：`.ribbon` / `.ribbon-tabs` / `.ribbon-body`
  （80px、白色圆角命令卡、无分组标题）、`.status-bar`（24px / 11.5px）。
- `packages/ui/src/genspark-panel.css`：`.ai-panel`（360px 白底）、
  `.ai-chat-empty`、`.ai-starter`、`.ai-input-box`、`.ai-send-btn`。

## 已对齐

- 灰色 ribbon 框 + 白色圆角命令卡、标签行左侧文件蓝标签与快速访问区
  （保存 / 撤销 / 重做 / 自动保存开关）、无分组标题。
- 开始页：剪贴板（粘贴 + 粘贴选项 + 剪切/复制）、字体（可输入字体/字号、
  A+/A-、清除格式、粗斜体下划线删除线、上下标、文字颜色、高亮）、
  段落（列表、增减缩进、四种对齐、行距）、样式（正文/标题 1-3）。
- 插入页：表格、链接、分割线、引用、代码块；视图页：缩放、段落标记。
- 自动保存开关真实生效（关闭后需手动保存）。
- AI 面板：360px 白底、14px 半粗标题 + 品牌块、空态 15px 标题 + 30px 胶囊、
  圆角 16 输入卡 + 36px 发送按钮 + 模型/品牌 chip。
- 纸张：画布 `#e6e6e6`、GenOffice 同款阴影、四角裁剪标记；状态栏 24px。

## Acceptance Criteria

- [x] AC1：功能区骨架与 GenOffice 的尺寸/配色/结构一致（截图核对 1280×860）。
- [x] AC2：字体、字号、行距、缩进命令落到文档（DOM 样式核对）。
- [x] AC3：自动保存开关可切换，状态栏显示保存状态。
- [x] AC4：粘贴选项菜单、剪切/复制可用。
- [x] AC5：`vue-tsc --noEmit` 与 `pnpm build` 通过。
- [ ] AC6：桌面独立窗口实机核对（浏览器同尺寸已验证）。

## 仍未对齐（下一批）

- 查找/替换、标尺、批注、修订追踪。
- 页面设置（纸张/页边距/方向）、多级列表、边框底纹、排序。
- 图片、页眉页脚、页码域、导入 docx。
- 标签页只有开始/插入/视图；GenOffice 还有绘图/设计/布局/引用/邮件/审阅。
