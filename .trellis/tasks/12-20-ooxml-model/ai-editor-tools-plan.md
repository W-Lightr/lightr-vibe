# 计划：补齐 AI 对编辑器的控制能力

目标：AI（`lightr-office` MCP / `office_apply_ops`）能覆盖编辑器里所有可编辑功能，并且读得到当前格式。

## 阶段 P0：看得见 + 基础格式 + 块结构 + 表格结构

- [x] `office_get_document` 每块返回 `format`：`fontFamily/fontSize/bold/italic/underline/strike/superscript/subscript/highlight/align/lineHeight/indent/firstLineIndent`；
      表格返回 `colWidths`、`cellAlign`（统一或 `mixed`）、`headerRow`、`fillCount/headerFill`
- [x] `set_block_format` 扩展：`italic/underline/strike/highlight/superscript/subscript/lineHeight/indent/firstLineIndent`
- [x] `delete_block {index}`、`move_block {from,to}`
- [x] 表格：`insert_table_row / delete_table_row / insert_table_column / delete_table_column`
- [x] 表格：`set_table_cell_align {index,row,col,align}`、`set_table_column_widths {index,widths}`、`set_table_header_row {index,enabled}`
- [ ] 表格：`merge_table_cells / split_table_cell`（Tiptap colspan/rowspan）

## 阶段 P1：内容元素

- [x] 图片：`insert_image {image:{src|dataUrl, alt?, width?, height?}, index?}`、`delete_image {index}`、`resize_image {index,width?,height?}`
- [x] 超链接：`set_link {index, find, href, all?}` / `remove_link {index, find?}`
- [x] 行内富文本：`insert_paragraph` / `replace_paragraph` 支持 `runs:[{text,bold?,italic?,underline?,strike?,color?,highlight?,href?}]`
- [x] 列表：`set_list {from,to,type: bullet|ordered|none}`
- [x] 分页符：`insert_page_break {index}`
- [ ] 页面：`set_page_setup {marginTop..., widthTwips, orientation}`（pageSetup 纳入文档状态）
- [ ] 图片对齐/环绕（编辑器 image 节点只有 width/height）

## 阶段 P2：文档级

- [ ] 页眉页脚文字/页码（把 OOXML op 接到 Agent，并让状态可读）
- [ ] 脚注/尾注、批注、修订接受/拒绝（同上）
- [ ] 多级撤销 + redo（history 增加 redo 栈）
- [ ] office MCP 对所有引擎注入（当前仅 Lightr Agent）
- [ ] 读取增强：按标题/关键词定位块（`get_document` 支持 `query`）

## 验收
- 每个 op 都有 Rust 单测（ops 层）与工具描述同步；
- 前端 `vue-tsc` 通过；
- 用一份真实文档跑「改格式、删块、移动块、增删行列、对齐、列宽」的端到端验证。
