# Word 基础功能收敛（已完成）

## 决策变更

用户重新评估后放弃 9 标签页高保真方案：**只做基础 Word 功能，
专业排版交给 WPS**。保留「开始 / 插入 / 视图」三个标签页。

## 已完成功能

- **格式刷**：两步式（复制源文字 marks + 段落属性 → 应用到目标选区），
  按钮激活态反馈。
- **分页符**：自定义 PageBreak 原子块节点，视觉虚线 + 标签；
  docx 导出 `w:br w:type=page`，导入还原为块节点。
- **符号**：Unicode 网格（标点/数学/货币/箭头/其他），点击插入到光标处。
- **图片**：Tauri 对话框 / 浏览器文件选择 → dataURL → Tiptap Image 节点；
  插入时读取真实宽高；docx 导出 ImageRun、导入还原 media。
- 保留原有：字体/字号、B/I/U/删除线、上下标、颜色/高亮、列表、缩进、
  对齐、行距、样式、表格、链接、查找替换、缩放、标尺、页面设置、导入导出。

## Acceptance Criteria

- [x] AC1：开始页格式刷复制/应用生效（实机 strong 从无到有）。
- [x] AC2：插入页可插入分页符、符号、图片。
- [x] AC3：导出 docx 含分页符 + 图片，导入后均还原（breaks=1, imgs=1）。
- [x] AC4：三个标签页无假按钮；专业功能未放入。
- [x] AC5：`vue-tsc` / `pnpm build` 通过。
- [ ] AC6：桌面独立窗口实机核对（浏览器 1280×860 已验证）。

## 实现关键点

- PageBreak 插入时必须追加空段落，否则紧随其后的输入会替换掉原子节点。
- Image 是块节点：docx 导出只能在 `blockNodes` 处理，`inlineChildren` 里也会处理
  会导致重复；导入需从 rels 预加载 media 为 dataURL。
- 测试计数要排除 Tiptap 的 `ProseMirror-separator` 伪 img。
