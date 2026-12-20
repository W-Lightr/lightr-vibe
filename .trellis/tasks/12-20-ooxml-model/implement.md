# Implement — 完整 OOXML 文档模型

## 已完成（2026-12-20 夜间）

- [x] `src-tauri/src/ooxml.rs`：docx 包检查
  - [x] 解析 `word/document.xml` 顶层块（段落/表格/sectPr），块文本与 `pStyle`
  - [x] 解析 `word/styles.xml`：docDefaults、basedOn 链、`rFonts`/`sz`、主题字体标记
  - [x] 计算每块“生效字体/字号”（run 直接格式 → 样式 → docDefaults）
  - [x] 统计 header/footer、批注数、修订数、节数，列出被原样保留的 part
- [x] `ooxml_patch_format`：part 级补丁保存
  - [x] `set_style_font`（默认 `includeDirect: true`，同步直接格式）
  - [x] `set_paragraph_font`（单段：pPr/rPr + 每个 run 的 rPr）
  - [x] 清除 `asciiTheme/eastAsiaTheme/hAnsiTheme`，写入 `rFonts` 与 `w:sz/szCs`
  - [x] 其余 part 字节原样复制（zip 重打包）
- [x] 单测 4 个（最小 docx fixture + 真实文档回归）
  - [x] 真实文档（`Downloads` 下 29KB 设计文档）：116 块 / 30 样式，标题=SimHei、正文=SimSun 解析正确
  - [x] 真实文档补丁：Heading1 → 宋体，同步 11 段直接格式，未编辑 part 全部一致
- [x] `office_apply_ops` 新增 `set_block_format`（index + fontFamily/fontSize/bold/color/textAlign）
  - 同时写块 attrs 与 run marks，导出 docx 时落到 `w:rFonts`
- [x] `AcademicFormat` 预设降级：块级 `fontFamily/fontSize` 压过学术预设
- [x] `WordRibbon`：无选区时字体/字号写块级（有选区仍走 run mark）
- [x] Office Agent 提示词与 `lightr-office` 工具描述补充格式 op 用法
- [x] 打开 docx 时用 `ooxml_inspect` 标注块：`ooxmlBlockIndex` / `styleId` / 生效字体字号
      （旧 Tiptap 导入保留为 fallback；页眉页脚/批注/修订在提示里说明“已原样保留、当前只读”）
- [x] **Word 样式工具**（Office 首页入口）：选择 docx → OOXML 检查（块/样式/页眉页脚/批注/修订）→ 选样式改字体/字号 → 另存副本（不改原文件）
- [x] “应用到所有同一样式段落”的编辑器入口（字体组「Layers」按钮；依赖导入时的 styleId）
- [ ] 保存走 `ooxml_patch_format`（原文件 + patch 栈），草稿 schema v2

## 验证

- `cargo test --lib office::`：13 passed
- `cargo test --lib ooxml::`：9 passed（3 个 ignored 真实文档/语料测试，已手动跑通）
- `cargo check --bins` / `vue-tsc --noEmit`：通过

## 未完成（下一阶段）

- [x] 保存/导出走 `ooxml_patch_format`：文件菜单「导出保真副本（OOXML）」
      （仅当从本地 docx 打开且**文本未改动**；把块级字体/字号补丁写回原文件，另存 `<原名>.ooxml.docx`）
- [x] `set_style_font` 的“全部标题”UI 入口（样式工具 + 编辑器「同样式」按钮）
- [x] 文本编辑也走 patch（`set_paragraph_text`：保留段落属性与单套 run 格式；
      多 run 不同格式 / 超链接 / 域 / 内容控件 / 修订会明确拒绝并提示改用「导出 Word」）
- [x] 草稿 schema v2：保存 `sourcePath` / `blockTexts` / `blockFormats`，重新打开后仍可「导出保真副本」
- [x] 表格结构补丁（`insert_table_row` / `delete_table_row` / `insert_table_column` / `delete_table_column`）：
      沿用 body 块下标；新行/列克隆相邻单元格式并清空文本；同步 `w:tblGrid`；
      含 `gridSpan`/`vMerge` 合并单元格或各行单元格数不一致时明确拒绝
- [x] `ooxml_inspect` 表格块补充 `rows`/`cols`/`merged`，UI 可展示并禁用合并表格
- [x] Word 文档工具升级为“暂存改动 → 一次应用”：样式字体 + 表格结构 + 单元格文本可混合排队，
      输出固定为 `<原名>.ooxml.docx`（多次应用覆盖同一文件）
- [x] 单元格文本补丁（`set_cell_text`）：只动目标格的第一段，保留 `tcPr`、段落属性与 run 格式；
      多段单元格（其它段有文字）明确拒绝；`ooxml_inspect` 暴露 `cells` 文本矩阵
- [x] 合并/拆分单元格（`merge_table_cells` / `split_table_cell`）：gridSpan + vMerge（restart/续接），
      拆分补回空单元格（沿用 tcW）；区域含已有合并、越界、未合并就拆都拒绝
- [x] 编辑器里的单元格文字也能补丁导出：导入时给 `table` 节点标 `ooxmlBlockIndex/ooxmlCells`，
      导出时按单元格文本差异生成 `set_cell_text`；增删行/列/表格会明确拒绝（提示改用「导出 Word」）
- [x] 页眉/页脚文字补丁（`set_part_text`）：`inspect` 返回 `headerParagraphs`/`footerParagraphs`，
      按 `part + 块下标` 只替换目标段落文字，保留页眉页脚里的表格/页码域/图片；其它 part 字节不变。
      Word 文档工具新增「页眉 / 页脚」面板（选择段落 → 改文字 → 加入待应用）
- [x] 脚注/尾注文字补丁（`set_note_text`）：按 `footnote|endnote + id + 段下标` 只替换目标段落，
      保留 `<w:footnoteRef/>` / `<w:endnoteRef/>` 编号标记与分隔符；其它 part 字节不变
- [x] 图片替换（`replace_image`）：`inspect` 列出 `word/media/*`（part/大小/扩展名），
      按 part 整体替换图片字节；校验扩展名与文件签名（png/jpg/gif/bmp/tiff/svg/webp）一致，
      位置/尺寸/环绕方式保留，其它 part 字节不变
- [x] 批注文字补丁（`set_note_text` + `noteKind: comment`）：`inspect` 返回 `commentParagraphs`
      （id/作者/段下标/文本），保留 `<w:annotationRef/>`、作者与日期；正文里的批注范围标记不动
- [x] 修订接受/拒绝（`accept_revisions` / `reject_revisions`）：内联 ins/del、`*Change` 属性、
      被删行/单元格（trPr del、tcPr cellDel）都处理；拒绝时 `delText` 还原为 `t`；
      有处理不了的修订结构会明确拒绝，避免留下半成品
- [x] 段落文本补丁支持超链接/内容控件/图片：保留这些元素，只替换它们之间的普通文字；
      新文字里找不到链接/控件文字时拒绝；复杂域（fldChar/instrText）仍拒绝
- [x] 混合格式段落改文字：多个 run 格式不同时不再整段拒绝，只改写“改动落点”的 run，
      加粗/斜体等其它 run 原样保留；改动跨越多个 run 时仍拒绝
- [x] 图片插入/删除（`insert_image` / `delete_image`）：插入会新增 `word/media/*`、document.xml.rels 关系、
      `[Content_Types].xml` Default，并按像素尺寸换算 EMU（限制页宽）；删除只移除正文 drawing 引用，
      媒介文件保留（`inspect` 标记 `used=false`）
- [x] 图片尺寸调整（`set_image_size`）：按 part 找到所有引用它的 drawing/pict，统一改写
      `wp:extent` 与 `a:ext`；只给宽或高时按原比例缩放
- [x] 复杂域文字（页码/交叉引用等）：把 `fldChar begin/separate/end + instrText + 域结果`
      作为一个整体保留，只用域结果文字和新文本做匹配；新文本里没有域结果、字段不完整或嵌套域时拒绝
- [x] 草稿 v3“原文件 + 补丁栈”：保存时把当前 diff（段落文本/字体、单元格文本）存成 `ops`；
      重开时若源文件存在，用 `ooxml_patch_bytes` 在内存里重放补丁 → 重新导入/标注，
      基线切到“已应用补丁”的文档后清空 ops；源文件不可用或重放失败则回退缓存的 Tiptap JSON
- [ ] 多步撤销/重做（当前补丁栈只用于重开恢复，Unicode 级撤销仍由 Tiptap 历史负责）
- [ ] 批注、修订、域、比较红line
- [x] 真实文档回归：`pnpm test:ooxml`（默认扫 `Downloads`，最多 20 份）
      - 解析 → 无操作保存字节一致 → 改标题样式字体生效 → 其它 part 不变
      - 合成 fixture 覆盖页眉/页脚/批注/超链接/表格的保留
- [x] 回归语料：`pnpm test:ooxml` 跑「20 份合成语料 + 真实文档语料」；
      合成语料覆盖页眉页脚/脚注/批注/修订/图片/超链接/混合格式/合并表格，每份都跑
      文本补丁、样式、表格增删行列、合并拆分、单元格文本、页眉页脚、脚注/尾注、批注、
      图片替换/插入/删除、修订接受
- [ ] 把真实语料从 3 份扩到 20 份（合成语料已覆盖功能组合，真实 Word 文档仍需补充）
