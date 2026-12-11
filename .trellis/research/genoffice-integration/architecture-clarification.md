# 架构澄清：文档引擎、可视化编辑器、AI 工具编辑

- Date: 2026-12-11

## 一句话

GenOffice 不是“一个 AI 直接改 Office 文件”的黑盒，而是三层：

```text
Office-like UI（自研）
  ↓ 用户操作
Editor Core（Tiptap / Univer / Konva）
  ↓ 文档模型 / 编辑操作
Document Engine（docx-engine / xlsx-gateway / pptx-engine）
  ↓ 读写真实文件
.docx / .xlsx / .pptx（OOXML + zip）
```

AI 走的是另一条入口，但最终落到同一个 Document Engine：

```text
AI Agent
  → CLI / MCP 工具
  → 结构化 ops（JSON）
  → Document Engine 校验并应用
  → 真实 Office 文件
```

## 1. 文档引擎是做什么的？

文档引擎是**文件格式与文档数据层**，不是 UI 控制器。

以 Word 为例，`docx-engine` 负责：

- 解析 `.docx` 的 `word/document.xml` 为块树（paragraph / table / image 等）
- 给每个块记录原始 XML 锚点（`docxIndex`）
- 把编辑后的块生成新的 OOXML 片段
- 只替换被修改的块，未修改块保留原始字节
- 重新打包 zip，其他文件条目字节级复制
- 处理样式、页眉页脚、批注、修订、图片、图表、文档属性等

Excel 的 `xlsx-gateway` + Rust `xlsx-engine` 负责：

- 读写 workbook / worksheet / cell
- 公式解析与计算缓存
- 格式、合并、图表、表格、筛选、条件格式、数据验证、批注、窗格等
- 真实 `.xlsx` 的 OOXML 结构

PPT 的 `pptx-engine` / `pptx-ops` / `pptx-render` 负责：

- 解析 slide / shape / text / image / group / theme
- 维护元素 id 与几何信息
- 应用结构化编辑 ops
- 渲染预览（PNG）
- 真实 `.pptx` 的 OOXML 结构

**文档引擎不“控制”用户怎么点按钮**；它决定：

- 文档数据如何表示
- 哪些编辑可以落地
- 保存时如何保持格式与字节保真
- 哪些能力 headless 可用、哪些必须依赖编辑器会话

## 2. 他们编辑文档采用工具方式吗？

要分“人编辑”和“AI 编辑”两条路径。

### 人工编辑：不是工具调用

用户在 GenOffice 界面里操作时：

```text
点击/输入/拖拽
  → Tiptap / Univer / Konva 的编辑器状态
  → 保存时走 Document Engine 的 patch/save 路径
```

这是正常的可视化编辑器交互，不是每次操作都发一个“工具调用”。

### AI 编辑：是工具/ops 方式

Agent 不直接改 XML，也不模拟鼠标。它调用：

- CLI：`genoffice docs apply --ops edits.json`
- MCP：`docs_apply` / `sheet_apply` / `slides_apply`
- 或 `create_docx` / `create_xlsx` / `create_pptx`

这些工具接收结构化 ops，例如：

```json
[
  { "op": "replace_blocks", "blocks": [...] },
  { "op": "set_cell", "cell": "B2", "formula": "=SUM(B3:B9)" },
  { "op": "setText", "element": "e_12", "text": "..." }
]
```

Document Engine 会：

1. 校验 op 是否合法
2. 定位目标 block / cell / slide element
3. 原子应用
4. 返回 JSON envelope（成功/错误/建议）
5. 失败时保持文件不变

所以答案是：

> **AI 编辑是工具/ops 方式；人工编辑是可视化编辑器方式；两者最终都走同一个文档引擎。**

## 3. 仿 Office 界面都是自己实现的吗？

**是的，GenOffice 的 Office-like 界面基本是自研的。**

它使用了很多开源库，但这些库只提供“编辑器内核”，不提供完整 Office 产品界面：

| 部分 | 来源 |
|---|---|
| Word 编辑内核 | Tiptap / ProseMirror（开源） |
| Excel 编辑内核 | Univer（开源） |
| PPT 画布 | Konva（开源） |
| Markdown 源码 | CodeMirror（开源） |
| 图标 | Fluent UI icons（开源） |
| Ribbon / 工具栏 / 菜单 / 面板 / 缩略图 / 状态栏 | **GenOffice 自研 React UI** |
| 主题 / 布局 / 交互 | **GenOffice 自研** |
| 文件打开/保存/版本/设置 | **GenOffice 自研** |

所以不是“装一个 Office UI 组件库就得到 Office”。GenOffice 只是把 Tiptap/Univer/Konva 这些内核组装成了一个完整产品。

## 4. 对我们项目的含义

如果 lightr-vibe 要做软件内可视化编辑器：

- 编辑器内核可以直接用开源库的 Vue 绑定：
  - Tiptap Vue 3
  - Univer + Vue 3 adapter
  - Vue-Konva
- 但 Office-like 界面要我们自己实现：
  - Ribbon / 工具栏
  - 菜单与快捷键
  - 属性面板
  - 页面/幻灯片缩略图
  - 文件树/版本/导出
  - Agent 修改文档模型的交互
- 文档引擎有两种选择：
  - 轻量：`docx` / SheetJS / PptxGenJS（保真有限）
  - 高保真：GenOffice engine（外部安装或 vendor sidecar）

## 5. 推荐理解方式

把三者类比成数据库系统：

- **Document Engine** = 数据库 + 事务 + 序列化层
- **Visual Editor** = 前端管理界面
- **AI Tools / Ops** = API 调用层

AI 不是“控制鼠标”，而是“调用 API 改数据”；用户不是“调 API”，而是“操作界面”；两者最终都改同一份文档数据。

## 6. “跟 AI 对话就能自动编写内容、调整格式”是怎么实现的？

核心不是让模型直接吐一段 XML 覆盖整个文件，而是：

```text
Agent 循环 + 文档上下文 + 结构化 ops + 文档引擎 + 编辑器状态更新 + 快照/校验
```

### 6.1 总体链路

```text
用户在 AI 面板输入：
  “把 Q3 数据做成摘要表，加一个柱状图，标题用公司模板样式”

  ↓
AI 面板收集：
  - 用户消息
  - 当前文件类型/路径
  - 当前选区 / 光标所在块 / 当前 sheet / 当前 slide
  - 必要的文档元数据（标题、sheet 名、slide 数、可用样式等）

  ↓
agent-core（ReAct / 工具循环）
  - 调 read 工具拿上下文（docs_read / sheet_read / slides_read）
  - 模型规划要改哪些 block / cell / slide element
  - 调 apply 工具提交结构化 ops
  - 调 check / audit / render 自检
  - 不满意则再读、再改

  ↓
Document Engine
  - 校验 op 合法性
  - 定位目标（block index / cell ref / element id）
  - 原子应用
  - 更新内存文档模型

  ↓
编辑器 UI
  - Tiptap / Univer / Konva 重新渲染
  - 用户立即看到内容与格式变化

  ↓
保存
  - 只把变化的块/单元格/元素写回 OOXML
  - 未修改部分保留原始字节
  - 保存快照，可回滚
```

### 6.2 AI 怎么拿到文档上下文？

不是把整个文件塞给模型，而是按需读取：

- Word：`docs read` 按 block 范围读取，返回块类型、文本、样式、标题层级等；`--full` 才读全文。
- Excel：`sheet read` 按 sheet / range / 列读取；`--formats` 才带样式；`--stats` 只看统计。
- PPT：`slides read` 返回 slide、element id、几何、文本、`effective` 样式及继承来源。

隐藏内容可以用占位符替代，模型看不到原文；AI 的读取工具按需取片段。这样既省上下文，也保护敏感内容。

### 6.3 AI 怎么改内容？

模型不直接改 XML，而是生成结构化编辑意图：

- Word：
  - `replace_blocks`：替换指定块，内容可以是 restricted HTML
  - `insert_content`：插入段落/列表/表格/图片
  - `findReplace`：查找替换
  - `insert_chart` / `edit_chart`
- Excel：
  - `set_cell`：设置值/公式/样式
  - workbook DSL：格式、图表、表格、筛选、条件格式、验证、批注、窗格
- PPT：
  - `setText`：改文本
  - `setTransform`：改位置/大小
  - `setFill` / `setFont` / `setLink`
  - `insert` / `delete` / `reorder` 元素

`docs apply` / `sheet apply` / `slides apply` 会校验目标是否存在、op 是否合法；失败时文件不变，并返回可重试的错误与建议。

### 6.4 AI 怎么调整格式？

格式不是模型“猜 CSS”，而是通过文档模型里的样式/格式字段：

- Word：
  - 读取已有样式 id，使用 `applyStyle` 引用样式
  - 需要新样式时用 `define_style`
  - 生成 OOXML 片段时只引用已有样式，避免破坏原文档
- Excel：
  - `sheet read --formats` 读取现有格式
  - ops 设置 number format、字体、填充、边框、列宽、行高、条件格式等
- PPT：
  - `slides read` 返回 `effective`（首 run 的字体/字号/颜色/粗斜体/对齐）和 `src`（值来自 run / paragraph / layout / master / theme）
  - `setFont` 写到 run 级，覆盖继承
  - `applyTheme` 改主题字体和颜色

所以“调整格式”本质是：

```text
模型决定“用哪个样式/改成什么格式”
  → 生成对应 ops
  → 引擎写入文档模型
  → 编辑器重绘
```

### 6.5 为什么能自动写一大段内容？

因为不是一次模型调用完成，而是 Agent 循环：

```text
read → plan → apply → check → render → fix
```

- Word：先读相关块，生成内容，应用后 `docs check` 检查空标题、断书签、陈旧目录等。
- Excel：生成数据/公式/图表，应用后 `sheet check` 检查公式错误、引用缺失、图表范围等。
- PPT：走 staged deck flow：
  - `guide slides design` 产出 style + outline
  - 每页生成 page spec
  - `slides check` 检查单页
  - `create --spec` 组装 deck
  - `slides audit` 检查溢出/重叠
  - `slides render` 返回 PNG 给模型“看”
  - 不满意的页用 `slides replace` 重做

### 6.6 为什么用户能立刻看到变化？

- 应用内 AI：ops 直接作用于当前编辑器的文档模型，Tiptap/Univer/Konva 立即重绘。
- 外部 Agent / CLI / MCP：写入文件后，`render` 生成 PNG 预览；或通过 App 内 HTTP MCP 驱动可见编辑器标签页。
- 每一轮 AI 修改是一个快照，可一键回滚；开启 Track Changes 时，Word 修改会显示为修订。

### 6.7 一句话总结

> **AI 对话编辑 = Agent 读取文档片段 → 规划 → 生成结构化 ops → 文档引擎校验并应用 → 编辑器重绘 → check/render 自检 → 快照保存。**
>
> 模型不直接改 XML，也不模拟鼠标；它通过工具和 ops 操作文档模型，文档引擎负责真实 Office 格式与保真。
