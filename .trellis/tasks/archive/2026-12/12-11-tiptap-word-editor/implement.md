# Implement — Tiptap Word 编辑器内核与 docx 导出

## 执行顺序

1. **类型**
   - `src/types/office.ts` 增加 `OfficeDocDraft`（`version: 1`、`title`、`content: JSONContent`、`updatedAt`）。
   - 从 `@tiptap/core` 引入 `JSONContent` 类型。

2. **docx 导出服务**
   - 新增 `src/services/officeDocx.ts`。
   - 实现 Tiptap JSON → docx 节点转换：
     - paragraph / heading / text / marks / link
     - bulletList / orderedList / listItem
     - blockquote / codeBlock / horizontalRule
     - table / tableRow / tableCell
   - 编号配置：`BULLET_REFERENCE` / `NUMBER_REFERENCE`，4 级。
   - `buildDocxBlob(doc)`、`downloadBlob(blob, filename)`、`docxFilename(title)`。

3. **WordEditor 替换**
   - 移除 contenteditable / execCommand / FormatAction。
   - `useEditor` + `EditorContent` + StarterKit + Placeholder + TextAlign + TableKit。
   - 工具栏改为 Tiptap commands，激活态用 `editor.isActive(...)`。
   - 字数用 `editor.getText()`。
   - 草稿读写改为 JSON；保留 dirty / debounce / beforeunload / onBeforeUnmount。
   - 顶部增加「导出 Word」按钮（`FileDown` 图标），导出时禁用并显示状态。
   - 导出成功 toast；失败 toast 错误信息。

4. **样式**
   - `.doc-editor` 的 Tiptap 内容样式：h1/h2/h3、p、ul/ol、blockquote、pre、table、hr。
   - Placeholder 使用 Tiptap Placeholder 的 `data-placeholder` 或 `is-editor-empty` class。
   - 保持现有纸面布局与 toolbar 高度。

5. **验证**
   - `pnpm build` 通过。
   - 浏览器手动验证：
     - 输入标题/正文
     - H1/H2/H3、粗斜下删
     - 列表、引用、代码块、水平线
     - 插入表格并编辑单元格
     - 刷新恢复
     - 导出 `.docx`
   - 用 Word/LibreOffice 打开导出文件确认无修复提示（至少检查文件可被解析）。

## 关键文件

- `src/types/office.ts`
- `src/services/officeDocx.ts`
- `src/views/office/components/WordEditor.vue`
- `package.json` / `pnpm-lock.yaml`（新增 Tiptap + docx）

## 回滚点

- 依赖可回滚：移除 Tiptap/docx 依赖，恢复上一版 WordEditor（contenteditable）。
- `officeDocx.ts` 独立，不影响其他模块。
- 草稿 key 不变；旧 JSON 草稿可被新编辑器读取；旧 HTML 草稿按空文档处理。

## 验证结果

- `pnpm build`：通过（vue-tsc + vite build）。
- 浏览器手动验证：Tiptap 编辑、H1/粗体、列表、表格、刷新恢复均正常。
- docx 导出：实际下载 `q4-product-plan.docx`，ZIP 内存在 `word/document.xml`，包含标题/段落/粗体/标题样式/列表编号/表格。
- 修复：列表项内插入的表格曾被 `paragraphsFromBlocks` 过滤掉；`listItems` 改为返回 `BlockChild[]` 并保留表格/代码块等块级节点。
- 未验证：Word/LibreOffice 实机打开（当前环境未安装/未执行）。

## 后续阶段

- Lightr Agent Office MCP + 文档 ops。
- docx 导入。
- 图片/图表/批注/修订。
- GenOffice 高保真引擎。
