# Tiptap Word 编辑器内核与 docx 导出

## Goal

把 Office 文档模式从演示级 `contenteditable` 升级为 Tiptap Vue 3 富文本编辑器，建立稳定的文档 JSON 模型，并支持导出真实 `.docx`，为后续 Lightr Agent 结构化编辑打底。

## Background / 已确认事实

- 当前 `WordEditor.vue` 使用原生 `contenteditable` + `document.execCommand`，仅用于验证窗口与交互。
- 当前草稿结构是 `{ title, html, updatedAt }`，HTML 不适合 AI 做 block/节点级操作。
- 项目已有 `OfficeWorkspaceView`、独立 `office-window`、`/office` 回退路由。
- Tiptap v3 StarterKit 已包含 Bold / Italic / Underline / Strike / Link / Heading / List / Blockquote / CodeBlock / UndoRedo 等常用扩展。
- 已安装依赖：`@tiptap/core`、`@tiptap/pm`、`@tiptap/vue-3`、`@tiptap/starter-kit`、`@tiptap/extensions`、`@tiptap/extension-text-align`、`@tiptap/extension-table`、`docx`。
- `docx` 9.x 支持浏览器端 `Packer.toBlob()`；无需 Node 文件系统。

## Requirements

- R1：文档模式使用 Tiptap Vue 3，不再使用 `contenteditable` + `execCommand`。
- R2：文档模型改为 Tiptap JSON：
  ```ts
  interface OfficeDocDraft {
    version: 1
    title: string
    content: JSONContent
    updatedAt: number
  }
  ```
- R3：工具栏支持：撤销、重做、加粗、斜体、下划线、删除线、H1/H2/H3、正文、无序列表、有序列表、引用、代码块、左/中/右对齐、插入表格。
- R4：工具栏按钮显示当前选区激活态；点击按钮不丢失选区。
- R5：文档内容与标题自动保存到 localStorage，刷新/重开窗口恢复；草稿结构损坏时安全回退为空文档。
- R6：支持导出真实 `.docx`：
  - 标题
  - 段落
  - H1–H3
  - 加粗/斜体/下划线/删除线
  - 链接（文本 + URL）
  - 无序/有序列表
  - 引用
  - 代码块（等宽字体）
  - 水平线
  - 表格
  - 文本对齐
- R7：导出文件名来自文档标题，非法字符替换为 `_`；导出失败给出明确提示。
- R8：不新增后端/Rust 改动；不接 GenOffice；不实现 docx 导入。
- R9：`pnpm build` 通过。

## Acceptance Criteria

- [x] AC1：文档模式由 Tiptap 渲染，原生 contenteditable 已移除。
- [x] AC2：标题、段落、H1–H3、粗体/斜体/下划线/删除线可编辑并保持。
- [x] AC3：无序/有序列表、引用、代码块、水平线可插入并显示。
- [x] AC4：表格可插入，单元格可编辑。
- [x] AC5：工具栏激活态随选区变化；点击工具栏不丢失选区。
- [x] AC6：刷新/重开窗口后标题与 JSON 内容恢复。
- [x] AC7：点击「导出 Word」生成 `.docx`；ZIP/OOXML 结构校验通过。*（未在 Word/LibreOffice 实机打开）*
- [x] AC8：导出内容包含标题、段落、格式、列表、表格。
- [x] AC9：`pnpm build` 通过。
- [x] AC10：浏览器手动验证编辑与导出流程。

## Out of Scope

- docx 导入。
- 图片、图表、批注、修订、页眉页脚。
- 高保真 OOXML 往返。
- Lightr Agent 工具接入。
- 表格/演示模式。
