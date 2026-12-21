# 计划：补齐 AI 对编辑器的控制能力

目标：AI（`lightr-office` MCP / `office_apply_ops`）能覆盖编辑器里所有可编辑功能，并且读得到当前格式。

## 阶段 P0：看得见 + 基础格式 + 块结构 + 表格结构 ✅

- [x] `office_get_document` 每块 `format`：fontFamily/fontSize/bold/italic/underline/strike/superscript/subscript/highlight/align/lineHeight/indent/firstLineIndent；
      表格 `colWidths/cellAlign/headerRow/fillCount/headerFill`；支持 `query` 关键字定位；返回 `pageSetup`
- [x] `set_block_format`：italic/underline/strike/highlight(textStyle.backgroundColor)/superscript/subscript/lineHeight/indent/firstLineIndent
- [x] `delete_block`、`move_block`
- [x] 表格行列增删、单元格对齐、列宽、表头行、合并/拆分（colspan/rowspan）

## 阶段 P1：内容元素 ✅

- [x] 图片：`insert_image`（src/dataUrl/width/height/align）、`delete_image`、`resize_image`、`set_image_align`；docx 导出支持对齐
- [x] 超链接：`set_link` / `remove_link`
- [x] 行内富文本：`runs:[{text,bold?,italic?,underline?,strike?,color?,highlight?,href?}]`
- [x] 列表：`set_list {from,to,type}`
- [x] 分页符：`insert_page_break`
- [x] 页面设置：`set_page_setup`（pageSetup 已纳入文档状态并回传编辑器）

## 阶段 P2：文档级（部分完成）

- [x] 多级撤销 + redo（HISTORY + REDO 栈；`office_doc_undo` / `office_doc_redo`），AI 面板工具栏有撤销/重做按钮
- [x] office MCP 对所有 `supports_mcp` 引擎注入（不再只限 Lightr Agent）
- [x] 读取增强：`get_document {query}` 按关键字定位块
- [x] 页眉页脚实时渲染：编辑器画布顶部/底部显示 header/footer；`set_header_text/set_footer_text` 改状态即刷新；
      草稿保存、导出 Word 写 Header/Footer、保真导出对“单段落页眉页脚”生成 `set_part_text`
- [x] 图片环绕（近似）：`set_image_wrap {left|right|none}`，编辑器用 CSS float 实现文字绕图；
      导出 Word 仍按内联输出（docx 库不支持 anchor）
- [ ] 页眉页脚在编辑器内直接手动编辑（当前只能 AI 改 / 导入）
- [ ] docx 级内容工具化到 Agent（脚注/批注/修订），需要“改 docx + 回推重载”或补丁栈方案

## 后续
- P2 剩余：docx 级内容（页眉页脚/脚注/批注/修订）工具化 + 撤销 UI
- 真实 Word 文档验收：图片插入/对齐、表格合并拆分、页面设置、列表/链接导出
