# Design — 完整 OOXML 文档模型

## 数据流

```
打开 docx(bytes)
  → inspect：解析 document.xml 顶层块 + styles.xml（docDefaults / basedOn / 主题字体）
  → 视图：块 + 生效字体/字号/样式（Tiptap 只负责渲染与输入）
编辑
  → 格式 op（set_style_font / set_paragraph_font / set_block_format）
  → 表格结构 op（insert/delete_table_row、insert/delete_table_column）
  → 写回 XML 片段（样式定义 / 段落直接格式 / run 格式 / 表格行与网格）
保存
  → 复制原 zip，仅替换 dirty 的 part；其余 part 字节不变
```

## 关键决策

| 决策 | 选择 | 理由 |
|---|---|---|
| 视图层 | 保留 Tiptap | GenOffice Docs 本身也用 Tiptap（3.31，243 个文件引用）；换编辑器成本 2–3 个月且 IME/表格易倒退 |
| 不支持内容 | 只读占位，原样保留 | 先保证“不丢”，再逐项开放编辑 |
| 引擎位置 | Rust（zip + quick-xml） | 无需 Node/Electron，随应用分发；用现有 `cargo test` 做回归 |
| 补丁粒度 | part 级替换 + 片段级 XML 编辑 | 既保真又不用整棵 XML 树重写 |

## 格式语义（重要）

Word 的字体优先级：**直接格式 > 样式 > docDefaults**，并可能被 `asciiTheme/eastAsiaTheme`
主题字体覆盖。因此：

- `set_style_font` 默认 `includeDirect: true`：改样式定义后，同步刷新使用该样式的段落
  里已有的直接格式；否则“已排版的文档改了样式看不到变化”。
- 补丁时必须删除 `*Theme` 属性，否则 Word 仍用主题字体。

## 代码落点

- `src-tauri/src/ooxml.rs`：`ooxml_inspect` / `ooxml_patch_format`，纯 Rust，part 原样复制。
- `src-tauri/src/office.rs`：新增 `set_block_format` op（块 attrs + run marks），供 Agent 使用。
- `src/views/office/editor/AcademicFormat.ts`：学术预设降级为默认值，块级字体/字号优先。
- `src/views/office/components/WordRibbon.vue`：无选区时字体/字号写块级 attrs。

## 表格结构补丁（阶段三）

- 索引统一用 **body 块下标**（与 `ooxml_inspect` 的 `index` 一致，表格/分节符也占号）。
- `insert_table_row` / `insert_table_column`：克隆相邻行/单元格（保留 `tcPr` 底纹、宽度、段落属性），
  只把 `w:t` 文本清空；插入列时同步在 `w:tblGrid` 插一个 `gridCol`，保持列数一致。
- `delete_table_row` / `delete_table_column`：删整行/整列，列删除同时删 `gridCol`。
- 拒绝而不是猜：含 `gridSpan`/`vMerge`、各行单元格数不一致、网格列数与单元格数不一致时返回错误，
  让用户改用 Word。
- 单元格文本（`set_cell_text`）：定位 `tbl → tr → tc → p` 字节范围，只替换格内第一段；
  多段且其它段有文字时拒绝。`inspect` 返回 `cells` 矩阵，既给工具 UI 展示，也作为编辑器的补丁基线。
- 合并/拆分（`merge_table_cells` / `split_table_cell`）：
  - 横向合并写 `<w:gridSpan w:val="N"/>` 并删掉被覆盖的单元格；
  - 纵向合并保留续接格（`<w:vMerge/>` + 空段落），最上面的格写 `<w:vMerge w:val="restart"/>`；
  - 拆分去掉 span/vMerge，并按跨度补回空单元格（沿用 tcW），指向续接格时自动上溯到 restart 格；
  - 区域内已有合并单元格、行列越界、没合并就拆分都会明确拒绝。
  - 索引用单元格下标（与 `cells` 矩阵一致），因此横向合并过的表格如果各行单元格数不同，只影响“增删列”这类按网格对齐的操作。

## 编辑器补丁导出的差异检测

- 段落/标题：`ooxmlBlockIndex` + `blockTexts`/`blockFormats` 基线，文本或块级字体变了就生成 op。
- 表格：`table` 节点带 `ooxmlBlockIndex` + `ooxmlCells`（导入时写入，随 Tiptap JSON 持久化）；
  导出时逐格比较（忽略空白差异），只生成改过的 `set_cell_text`。
  行/列数、表格数量与基线不一致时明确拒绝，避免静默丢改动。

## 页眉 / 页脚文字（阶段四）

- `root_block_ranges(xml, root)`：把原来的 body 扫描泛化成 body / `w:hdr` / `w:ftr` 三种根。
- `inspect` 返回 `headerParagraphs` / `footerParagraphs`：`part + 块下标 + 文本`，编辑器仍只读。
- `set_part_text`：只允许 `word/header*.xml` / `word/footer*.xml`，按块下标复用段落文字补丁；
  多次改同一个 part 走内存缓存，不会互相覆盖；只替换目标 part，其余 part 字节不变。
- 拒绝场景：part 不在页眉页脚白名单、块下标越界、目标不是段落、段落含域/超链接/修订。

## 脚注 / 尾注文字（阶段五）

- `note_elements(xml, element)`：扫 `word/footnotes.xml` / `word/endnotes.xml` 里的 `<w:footnote>` / `<w:endnote>`，
  返回 id 与字节范围；跳过 `-1`/`0` 分隔符（`w:type="separator"` / `continuationSeparator`）。
- `inspect` 返回 `notes`：`kind + id + 段下标 + 文本`，UI 里可选任意注释段落改字。
- `set_note_text`：定位到具体 note 元素后复用段落文字补丁，只替换目标 part。
- 段落里的 `<w:footnoteRef/>` / `<w:endnoteRef/>` 编号标记（一个 `w:r`）**原样保留**，
  文字 run 合并成一个新 run 放在标记之后——否则补丁后脚注编号会消失。
- 拒绝：分隔符 id、id 不存在、段下标越界、目标不是段落。

## 图片替换（阶段六）

- `inspect` 列出 `word/media/*`：part 名、字节数、小写扩展名。
- `replace_image`：`part + dataBase64`，整段替换媒体字节；只允许 `word/media/` 下已存在的 part。
- 扩展名与内容签名必须一致（png/jpg/gif/bmp/tiff/svg/webp 检查 magic；emf/wmf 不校验），
  防止“把 jpg 改名成 png”导致 Word 打不开。
- 只替换媒体 part，`document.xml` 里的 drawing/relationship 不动，所以位置、尺寸、环绕方式都保留。

## 批注文字（阶段七）

- `inspect` 返回 `commentParagraphs`：`id + 作者 + 段下标 + 文本`（`word/comments.xml`）。
- `set_note_text` 扩展 `noteKind: comment`，复用脚注那套元素定位与段落补丁，id 从 0 开始。
- 段落里的 `<w:annotationRef/>` 与脚注 `footnoteRef` 同一处理：标记 run 原样保留，新文字放在其后。
- 作者/日期属性、正文里的 `commentRangeStart/End` 都不动；只替换 `word/comments.xml`。

## 修订接受 / 拒绝（阶段八）

- 纯字节删除/去标签，不重排 XML：`remove_element_bounded` / `unwrap_element`（同名元素按深度配对，
  避免嵌套表格的 `w:tr`/`w:tc` 被截断）、`remove_marked_elements`（行级 `trPr/del`、单元格级 `tcPr/cellDel`）。
- 接受：删 `w:del` 子树、去 `w:ins`/`w:moveTo` 标签、删 `w:moveFrom`、删被删行/单元格；
  拒绝：删 `w:ins` 子树、去 `w:del` 标签、`delText → t` 还原文本、删新增行/单元格。
- 两种模式都清掉 `*Change`（rPrChange/pPrChange/tblPrChange…）属性变更记录。
- 收尾检查：如果还有 `ins/del/moveFrom/moveTo/*Change/cellIns/cellDel` 残留就报错拒绝，
  宁可让用户用 Word，也不产出半成品。
- UI 在「修订」面板里两个按钮并入待应用队列；因为会改变段落顺序，提示单独应用。

## 段落文字里的“保留元素”（阶段九）

- 段落里的超链接、简单域（fldSimple）、内容控件（sdt）、修订（ins/del）、智能标记，
  以及图片/对象 run，都当作“保留元素”：不参与 run 合并，原样留在原位。
- 新文本按这些元素的文字切成若干段（第一个链接前、链接之间、最后一个之后）：
  段内第一个普通 run 改写成该段文字（沿用它的 rPr），其余普通 run 删除；
  某段没有普通 run 时按边界插入一个无格式 run。
- 新文本里找不到某个链接/控件文字 → 拒绝（说明用户改了链接文字，写回会丢链接目标）。
- 复杂域（`fldChar` + `instrText`）整段拒绝：域结果和指令混在一起，改写会破坏域。
- run 收集改为按 `<w:p>` 直接子元素深度扫描，不再把超链接里的 run 当成段落 run。

## 混合格式段落的文字补丁（阶段十）

- 段落里多个 run 格式不同时，不再整段拒绝、也不再合并（合并会丢局部加粗/斜体/颜色）。
- 用新旧文本的**公共前缀/后缀**定位改动区间；改动必须落在同一个 run 内：
  只把那个 run 的文字改写成「run 内前缀 + 新文字 + run 内后缀」，其余 run 原样保留。
- 插入点落在两个 run 之间时归到后一个 run（在“加粗词”后面补字不会把新字变加粗）。
- 改动跨越多个 run（例如删掉半个加粗词再改后面的正文）无法判断格式归属 → 明确拒绝。

## 图片插入 / 删除（阶段十一）

- `insert_image`（`dataBase64 + extension [+ index]`）：
  - 新增 `word/media/image{N}.{ext}`（N 由包内已有图片名递增，不复用）；
  - 在 `word/_rels/document.xml.rels` 追加 image 关系（rId 取当前最大值 +1，缺文件时新建最小 rels）；
  - 在 `[Content_Types].xml` 补 `<Default Extension=...>`（已存在则跳过）；缺少该 part 时明确拒绝；
  - 生成最小合法的 `<wp:inline>` drawing（命名空间就地声明，不依赖 document.xml 根），
    `wp:docPr id` 取文档内最大值 +1；
  - 尺寸优先用传入 EMU，否则解析 png/gif/bmp/jpeg 像素并换算（1px = 9525 EMU），超过页宽等比缩放；
  - 插入位置：有 `index` 时插在该块之后，否则插在 `<w:sectPr>` 之前（文末，遵循 sectPr 必须是 body 最后一个子元素）。
- `delete_image`（`part`）：通过 rels 找到引用该媒介的 rId，删除正文里包含 `r:embed/r:id` 的
  `drawing`/`pict`/`object` 元素；媒介文件与关系保留（Word 忽略未引用图片），
  `inspect` 用 `used` 标记正文是否还引用它。
- 注意：`write_zip_replacing` 现在会在末尾补写 replacements 里新增的 part（之前只能替换已有条目）。

## 图片尺寸调整（阶段十二）

- `set_image_size`（`part [+ widthEmu] [+ heightEmu]`）：通过 rels 找到该媒介的所有 rId，
  再定位正文里引用它们的 `drawing`/`pict`/`object`，统一改写 `wp:extent` 与 `a:ext` 的 cx/cy。
- 只给宽或高时按第一个实例的现有宽高比缩放；两个都不给、宽高为 0、图片未被引用都明确拒绝。
- 只改尺寸标签，不动位置/环绕方式；插入图片时生成的尺寸同样可以用它再调整。

## 回归语料（合成 + 真实）

- `synthetic_corpus()` 生成 20 份结构各异的 docx（纯文字/表格/合并表格/页眉页脚多段/脚注尾注/
  超链接/混合格式/内容控件/内联修订/表格行修订/图片引用与未引用/双图/综合组合），
  写入临时目录后与真实语料共用 `run_corpus(dir)` 的检查流程。
- `regression_synthetic_corpus` 不 ignore，`cargo test` 每次都会跑；`scripts/ooxml-regression.ps1`
  先跑合成语料再跑 `LIGHTR_OOXML_CORPUS`（默认 Downloads）里的真实文档。
- 每份文档的检查：inspect → 无操作保存字节一致 → 段落文本补丁 → 改标题样式字体 → 表格增删行/列 →
  单元格文本 → 合并/拆分往返 → 页眉页脚文字 → 脚注/尾注 → 批注 → 图片替换 → 插入/删除图片 → 接受修订。
- 文本补丁在真实文档里遇到合法拒绝（复杂域等）只打印 skip，不判失败。

## 复杂域文字（阶段十三）

- 复杂域（`fldChar begin` → `instrText` → `separate` → 结果 → `fldChar end`）视为一个整体 span：
  域指令、分隔符、结果 run 全部原样保留，只把“结果文字”拿来和新文本做匹配。
- 新文本里必须仍有域结果文字（例如页码 `1`），否则拒绝——否则域结果会被清空、Word 里显示为空白。
- 段落里的普通文字按域 span 切段替换；域前后的文字都能正常改。
- 拒绝：嵌套域（TOC/PAGEREF 等）、字段不完整（缺 end）、新文本丢了域结果。
- 同时把“保留 span 会覆盖多个子 run”的情况处理好了：输出时跳到 span 末尾，避免同段 run 被重复输出。

## 草稿 v3：原文件 + 补丁栈（阶段十四）

- 草稿仍保存 Tiptap JSON（视图兜底）与导入基线；v3 额外保存 `ops`：
  保存时用 `collectOoxmlOps()` 对当前视图做 diff（段落文本/块级字体、表格单元格文本），得到相对源文件的补丁栈。
- 重开流程：`onCreate` 时若有 `sourcePath + ops`，调用新命令 `ooxml_patch_bytes`（内存打补丁，不落盘）→
  `importDocx` 重新导入 → `ooxml_inspect_bytes` 重新标注 → `setContent`。
  基线切到“已应用补丁”的文档，`ops` 变空，后续编辑从新基线继续 diff。
- 失败降级：源文件被移动/删除、补丁失效、解析失败时保留缓存 JSON 视图并提示，不打断编辑。
- 页面设置随重放结果同步；`persistDraft` 延后一拍执行（`onCreate` 时 `editor.value` 尚未赋值）。
- 补丁栈只用于“重开恢复”，不替代 Tiptap 的撤销历史；图片 op 不会进栈（编辑器没有图片编辑入口）。

## Office 工具返回值瘦身（上下文膨胀修复）

- 背景：`office_get_document` / `office_apply_ops` 原来回传整篇 Tiptap JSON，写文档 Agent 每轮工具调用都会把
  整篇文档塞进上下文，几轮后请求体可达 MB 级，被模型网关截断 → `Stream decode error: error decoding response body`。
- `office_get_document` 改为紧凑视图：`{docId,title,blockCount,charCount,range,blocks:[{index,type,text,level?,rows?,cols?}],outline,truncated}`，
  支持 `from / count / maxChars`（默认 40 块 / 8000 字），表格输出行列数 + 文本预览。
- `office_apply_ops` 只返回 `applied` 摘要 + 计数 + 大纲，不再回传正文；要继续读用 `office_get_document`。
- 工具描述与 Office Agent 提示词同步更新；`call_tool` 的 socket 协议与前端快照事件不变。

## 上下文压缩可视化

- 新 util `utils/compaction.ts`：统一解析各家上报的压缩事件（`_meta.contextCompaction`、`_meta["opencode/compaction"]`、
  `sessionUpdate: compaction/compaction_update`、`update.compaction`），可选 detail（摘要/压缩前后 token）。
- 编码会话：`applyUpdate` 命中后在时间线插入一条 `compaction` 消息（渲染成居中分隔线「上下文已压缩，早期消息已归档为摘要」），
  并通过 `compactionNotice` 弹一次性 toast；claude 用合成工具调用上报时吞掉那条工具卡，避免重复。
- Office Agent：同解析逻辑，插入 `role: 'system'` 的分隔消息；面板渲染为细线提示。
- 1.5s 内重复上报去重（tool_call + tool_call_update 常见）。
- v2 ACP 归一化放行 `compaction_update` / `compaction` 变体（v1 本来就原样透传）。

## 表格底纹 / 斑马纹（AI 可改）链路

1. **文档模型**：`AcademicFormat` 给 `tableCell/tableHeader` 加全局属性 `background`（`#RRGGBB`），
   渲染为 `style="background-color"`；`officeDocxImport` 把 `w:tcPr/w:shd@w:fill` 读成该属性。
2. **Agent 工具**（`office.rs`）：`set_table_style {index,zebra?,fill?,headerFill?,clear?}`（表头底纹 + 数据行斑马纹），
   `set_table_cell_style {index,row,col,fill?}`（单格设置/清除）；`office_get_document` 的表格块给出 `fillCount/headerFill`。
3. **docx 导出**（`officeDocx.ts`）：单元格 `background` → `TableCell(shading.fill)`，表头无显式底纹时仍用 F5F5F5。
4. **保真补丁**（`ooxml.rs`）：`inspect` 新增 `cellFills` 矩阵；新 op `set_cell_shading {index,row,col,fill?}` 写/删 `tcPr/w:shd`；
   编辑器 diff 把单元格 `background` 与 `ooxmlCellFills` 基线对比后生成补丁。
5. **提示词/工具描述**：Office Agent 系统提示与 `lightr-office` MCP schema 同步加入两个新 op。

## 后续阶段

1. 打开时用 inspect 结果初始化视图（blockId/styleId/directFormat），替换旧 import。
2. 保存走 patch（原文件 + 改动记录），草稿 schema v2。
3. 批注作者/日期编辑、图片插入删除、补丁栈草稿。4. 批注、修订、域、比较红line（可复用 docx-engine 或 GenOffice CLI）。
