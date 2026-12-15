# 导入 docx 到 Word 编辑器

## Goal

补齐「新建 → 编辑 → 导出」闭环缺的一半：把真实 .docx 读回编辑器，标题/格式/表格/页面设置尽量还原。

## 参考与边界

GenOffice `packages/docx-engine/src/parse.ts` 有 44 万字节、上千特性，不能整体移植。
本任务只覆盖编辑器真实支持的节点/mark，其余内容跳过并提示，不静默伪造。

## 已完成

- 入口：首页「打开本地文件」卡片、Word 文件菜单「打开 Word 文档…」。
- Tauri：`dialog.open({filters: docx})` → `fs_read_binary` → Blob；浏览器：`<input type=file>`。
- `officeDocxImport.ts`：JSZip 解 `word/document.xml` + DOMParser，映射：
  - 块：段落 / 标题 1-3 / 项目符号 / 编号列表 / 表格
  - 行内：粗体 / 斜体 / 下划线 / 删除线 / 上下标 / 超链接
  - textStyle：字体 / 字号 / 颜色 / 高亮
  - 段落：对齐 / 缩进 / 行距
  - `w:sectPr`：纸张 / 方向 / 页边距
  - 跳过并提示：图片、域、修订
- 导入后整篇 setContent + 落草稿 + registerOfficeDocument（Agent 立刻可读）。
- 显式依赖 `jszip@3.10.2`；Rust 新增 `fs_read_binary` + 单测；
  office capability 加 `dialog:allow-open`。

## Acceptance Criteria

- [x] AC1：首页与文件菜单入口可打开 docx 并进入编辑器。
- [x] AC2：标题与正文还原；粗体/列表/表格回环正确。
- [x] AC3：页面设置（A4 纵向）从 `w:sectPr` 恢复。
- [x] AC4：跳过项有提示；无解析异常。
- [x] AC5：`cargo test --lib fs::tests` 7 通过（含新增 binary roundtrip）、
  `vue-tsc` 与 `pnpm build` 通过。
- [ ] AC6：Tauri 实机用系统对话框导入（浏览器 file input 已验证，桌面路径未实测）。

## 未对齐 GenOffice

图片、页眉页脚、修订、域、样式表级联、SmartArt、图表、脚注尾注、多级列表样式。
