# Design — Tiptap Word 编辑器内核与 docx 导出

## 目标与边界

- 目标：用 Tiptap Vue 3 替换 contenteditable，建立 JSON 文档模型，支持基础富文本与 `.docx` 导出。
- 边界：只改前端；不接 GenOffice；不做 docx 导入；不做图片/图表/批注/修订。
- 依赖：Tiptap 3.35.x、docx 9.x。

## 架构与数据流

```text
WordEditor.vue
  ├─ Tiptap useEditor
  │    ├─ StarterKit
  │    ├─ Placeholder
  │    ├─ TextAlign
  │    └─ TableKit
  ├─ 工具栏（editor.chain().focus()...）
  ├─ localStorage 草稿
  │    └─ { version, title, content: JSONContent, updatedAt }
  └─ 导出按钮
       → services/officeDocx.ts
       → Tiptap JSON → docx Document
       → Packer.toBlob()
       → 浏览器下载
```

## 文件与职责

| 文件 | 职责 |
|---|---|
| `src/types/office.ts` | 增加 `OfficeDocDraft`（Tiptap JSONContent） |
| `src/services/officeDocx.ts` | Tiptap JSON → docx Document / Blob / 下载 |
| `src/views/office/components/WordEditor.vue` | Tiptap 编辑器、工具栏、草稿、导出入口 |

## 编辑器配置

```ts
const editor = useEditor({
  content: draft?.content ?? { type: 'doc', content: [{ type: 'paragraph' }] },
  extensions: [
    StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
    Placeholder.configure({ placeholder: '开始写作，或让 Lightr Agent 帮你起草…' }),
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    TableKit.configure({ table: { resizable: true } }),
  ],
  onUpdate: () => { updateCount(); scheduleSave() },
})
```

说明：

- Tiptap v3 StarterKit 已包含 Bold / Italic / Underline / Strike / Link / Heading / List / Blockquote / CodeBlock / UndoRedo。
- 不重复安装 `@tiptap/extension-underline` / `@tiptap/extension-link`，避免重复扩展。
- 表格使用 `TableKit`（`@tiptap/extension-table`）。

## 工具栏契约

| 按钮 | 命令 |
|---|---|
| 撤销 / 重做 | `undo()` / `redo()` |
| 加粗 / 斜体 / 下划线 / 删除线 | `toggleBold()` / `toggleItalic()` / `toggleUnderline()` / `toggleStrike()` |
| H1 / H2 / H3 / 正文 | `toggleHeading({ level })` / `setParagraph()` |
| 无序 / 有序列表 | `toggleBulletList()` / `toggleOrderedList()` |
| 引用 / 代码块 | `toggleBlockquote()` / `toggleCodeBlock()` |
| 水平线 | `setHorizontalRule()` |
| 左/中/右对齐 | `setTextAlign('left'|'center'|'right')` |
| 表格 | `insertTable({ rows: 3, cols: 3, withHeaderRow: true })` |

激活态：`editor.isActive('bold')`、`editor.isActive('heading', { level: 1 })`、`editor.isActive({ textAlign: 'center' })` 等。

## 草稿契约

```ts
export interface OfficeDocDraft {
  version: 1
  title: string
  content: JSONContent
  updatedAt: number
}
```

- localStorage key 沿用 `lightr.office.docDraft.v1`。
- 读取时校验 `version === 1`、`title` 为 string、`content` 为 object。
- 兼容旧 HTML 草稿：若读到旧结构（有 `html` 无 `content`），丢弃并按空文档处理，避免把 HTML 当 JSON 注入。
- 输入后 400ms 防抖保存；`beforeunload` 与 `onBeforeUnmount` 补写。
- 无编辑不写入空草稿（保留上一任务的 dirty 保护）。

## docx 导出契约

`services/officeDocx.ts` 导出：

```ts
export async function buildDocxBlob(doc: OfficeDocDraft): Promise<Blob>
export function downloadBlob(blob: Blob, filename: string): void
export function docxFilename(title: string): string
```

转换规则：

- `doc` → sections[0].children
- `paragraph` → `Paragraph`，支持 textAlign
- `heading` → `Paragraph({ heading: HeadingLevel.HEADING_n })`
- `text` → `TextRun`，marks 映射 bold / italics / underline / strike；`link` 用 `ExternalHyperlink`
- `bulletList` / `orderedList` → 编号配置 `LevelFormat.BULLET` / `DECIMAL`
- `blockquote` → 带缩进的段落
- `codeBlock` → 等宽字体段落 + 浅灰底
- `horizontalRule` → 底边框段落
- `table` → `Table` / `TableRow` / `TableCell`
- 未识别节点：递归其 content；无 content 则跳过

导出文件名：

```ts
(title.trim() || '未命名文档').replace(/[\\/:*?"<>|]/g, '_') + '.docx'
```

## 关键取舍

1. **JSON 而不是 HTML**：AI 后续按节点/块操作；HTML 只能整段替换。
2. **StarterKit 优先**：减少依赖和重复扩展；只额外加 Table/TextAlign/Placeholder。
3. **docx 库而不是 GenOffice**：本阶段不要求外部安装，先打通“可导出真实 Word 文件”。
4. **不做图片**：图片导出需要 fetch/转码与格式判断，留到下一阶段。
5. **不做 docx 导入**：导入涉及 OOXML 解析与保真，先保证创建/导出闭环。

## 风险与缓解

- Tiptap 版本/扩展重复：按 v3 StarterKit 清单，不重复引入 Link/Underline。
- docx 类型严格：导出服务单独文件，类型错误集中修复。
- 大文档性能：MVP 可接受；后续按需加 `shouldRerenderOnTransaction` 优化。
- 旧草稿结构：读取时校验 version，旧 HTML 草稿直接丢弃。
