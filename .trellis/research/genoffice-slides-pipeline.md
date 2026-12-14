# GenOffice Slides 生成管线与风格系统（源码研究）

- **Source**: https://github.com/genspark-ai/genoffice
- **Commit**: `17c75ec2e64449ea33908510237bd59f43d75cd1`
- **License**: Apache-2.0（`ee/` 为商业占位，不在本仓库）
- **Date**: 2026-12-13
- **Purpose**: 研究 GenOffice 如何生成「带图、有风格」的 PPT，以及生成前的问卷/风格询问流程，作为 Lightr Office 演示页的仿照依据。

---

## 1. 结论先行

GenOffice 的 PPT 不是让模型直接「一页页写 JSON 元素」，而是一条**分层流水线**：

```
问卷 ask_clarification
  → 风格 Skill（Style JSON：色板/字体/文字样式/卡片/版式语言）
  → 大纲 Outline（每页 title/type/layout/brief/image_queries）
  → 逐页 Page Spec（1280×720 的 shape/text/image/table/chart 元素）
  → 图片：按 image_queries 自动搜索/生成，填入真实 URL
  → 渲染 + 布局审计/QC（几何/视觉/观感）
  → 逐页落到画布
```

关键点：

1. **先问再做**：整套新 deck 必须先出 2–4 个关键取舍问题（受众、场景、语气/风格、内容重点），答案进入生成上下文；只加页/改页不问卷。
2. **风格先行**：先单独生成一份 **Style Skill**（JSON），所有页面只从这份风格指南设计，保证整份 deck 一致。
3. **系统负责排版**：模型只写每页 brief 与 page spec；系统负责找图、生成页面、布局审计、返工。
4. **真实图片**：按 `image_queries` 自动搜索真实图片 URL；可用图像生成时每页最多两张；没有图片时用排版/色块/形状，**绝不放假的占位图**。
5. **封面/封底可以很大胆**：大字号、满版图、一个巨大的数字；内容页保持克制的网格；整份 deck 只留一个「记忆点」。

---

## 2. 源码入口

| 关注点 | 文件 |
|---|---|
| 幻灯片 AI 面板、工具循环、问卷挂载 | `apps/slides/src/renderer/ai/AiPanel.tsx` |
| 幻灯片 AI 工具与 DeckAccess | `apps/slides/src/renderer/ai/slides-skill.ts` |
| 生成系统提示（问卷/图片/generate_deck） | `apps/slides/src/renderer/ai/prompts/system.md` |
| 风格 Skill 提示 | `packages/pipelines/src/slides/prompts/style-skill.md` |
| 风格 JSON 形状 / 指南 | `packages/pipelines/src/slides/guides/parts/style-shape.md`、`style-guide.md` |
| 大纲提示 | `packages/pipelines/src/slides/prompts/outline.md` |
| 单页 Page Spec 提示 | `packages/pipelines/src/slides/prompts/page-spec.md` |
| 版式/设计库 | `packages/pipelines/src/slides/guides/parts/layout-library.md`、`design.md`、`anti-patterns.md` |
| 页面数据结构 | `packages/pipelines/src/slides/page-spec.ts`、`deck-spec.ts`、`deck-style.ts` |
| 页面生成/草稿/落页 | `apps/slides/src/renderer/ai/page-generate.ts`、`page-draft.ts` |
| 布局审计 / QC | `packages/pipelines/src/slides/layout-audit.ts`、`apps/slides/src/renderer/ai/slide-qc.ts`、`prompts/qc-*.md` |
| 缩略图 | `apps/slides/src/renderer/SlideThumb.tsx` |
| 插入功能区 | `apps/slides/src/renderer/components/RibbonInsertTab.tsx` |

`AiPanel.tsx` 中与生成流程直接相关的接口：

- `access.askClarification(questions)`：返回 Promise，把问题卡挂到聊天里，等待用户提交/取消。
- `access.generateStyleSkill(...)`：一次独立的 LLM 调用，只产出 Style JSON。
- `access.planDeckOutline(...)`：拿 Style + 主题 + 上下文，产出 `{core_hook, pages[]}`。
- `access.generatePage(...)`：按 page brief + 风格 + available images 产出单页 spec。
- `landGeneratedPages(...)`：主进程把页面草稿落成可渲染的 slide；一页页出现。
- QC 阶段：`slide-qc.ts` 对生成页做几何/视觉检查，必要时整页回滚。

---

## 3. 问卷流程（ask_clarification）

`system.md` 里写得非常明确：

- **新 deck 必须**先调用 `ask_clarification`，出 **2–4 个关键取舍问题**：
  - 受众（谁看、做什么决策）
  - 使用场景（汇报/路演/培训…）
  - 语气/风格（商务稳重、科技、极简…）
  - 内容重点（KPI / 里程碑 / 数据 / 风险…）
- 每个问题要给出**真正不同**的选项，不能是换皮。
- 问题卡由 UI 自动显示，助手回复里不要重复问题文本。
- 答案作为 `context` 传给 `generate_deck`，之后才开始研究/生成。
- **只加几页或修改时不需要问卷**。

对应 UI：`AiPanel.tsx` 的 `activeClarify` + `clarifyResolverRef`；卡片组件在 `apps/html/src/renderer/components/ClarifyCard.tsx`（共享实现，slides 通过测试与样式引用）。

---

## 4. 风格 Skill（Style JSON）

`style-skill.md` 让模型只输出一个 JSON：

```json
{
  "colors": {"background":"#RRGGBB","text":"#RRGGBB","muted":"#RRGGBB",
             "accent1":"#RRGGBB","accent2":"#RRGGBB","surface":"#RRGGBB","border":"#RRGGBB"},
  "fonts": {"title":"Font Name","latin":"Font Name","body":"Font Name"},
  "text": {
    "title": {"sizePt":36,"bold":true,"color":"text","font":"title"},
    "subtitle": {...}, "heading": {...}, "body": {...}, "caption": {...}, "number": {...}
  },
  "boxes": {"card": {"fill":"surface","padding":24,"gap":12}},
  "language": "用一段话说明：风格来自什么、情绪、颜色怎么用、图片和数字怎么处理、装饰、封面/封底的处理、内容页的网格数字（标题框、内容起点、重复元素坐标）"
}
```

`style-guide.md` 的设计约束（对我们仿照最有价值的部分）：

- 颜色必须是具体 hex；`background`/`text` 必填且可读；深浅页同时命名两套文字色。
- 风格要**来自主题本身**（行业、材质、受众每天看到的东西），不要默认「奶油底+衬线标题+陶土色」「近黑+酸性亮色」「白底+企业蓝+圆角卡片+灰阴影」这些模板脸；用户明确指定风格时优先用户。
- 字体：`body` 必填；中文 deck 的 `title` 是 CJK 字体，`latin` 是拉丁/数字字体；字体必须来自可用字体列表。
- 文字样式可加 `sizePt/bold/italic/color/font/spacingPt/align/lineSpacingPct`；封面/封底单独定义 `coverTitle`/`coverSubtitle`。
- 卡片/面板样式可定义 `fill/gradient/stroke/radius/shadow/padding/gap`。
- `language` 最后要给出**内容页的页面框架数字**：标题框 x/y/width、内容起点 y、页码/页脚/标题上方标签/分隔线的 x/y/width（1280×720 画布）。
- 整份 deck 只把「大胆」花在一个地方：一个颜色、一种数字排法或一个重复形状，其他装饰克制。

---

## 5. 大纲（Outline）

`outline.md` 只输出：

```json
{"core_hook":"...","pages":[{"title":"","type":"","layout":"","brief":"","image_queries":[]}]}
```

- `core_hook`：整份 deck 的核心叙事钩子。
- 每页 `type`：cover / section / content / kpi / closing 等；`layout` 从版式库词汇里选，但只是词汇不是菜单。
- `brief` 要具体：这页承载什么真实内容、数据、图片；模糊 brief 会生成泛泛的页面。
- `image_queries`：这页需要的图片关键词（英文、具体场景，而不是泛词）。`generate_deck` 内部按关键词搜索并去重。

`layout-library.md` 提供内容页的常见版式（左右分栏、三卡、时间线、KPI 网格、大图+标题等），但页面最终由 Page Spec 自由设计。

---

## 6. 单页 Page Spec（真正决定「好不好看」）

`page-spec.md` 定义 1280×720、左上原点的页面元素：

- **Shape**：`rect / roundRect / ellipse / triangle / arrow / chevron / diamond / star5 / line / lineArrow / path` 等 OOXML 预设；可选 `fill/gradient/stroke/dash/shadow/glow/rot/flip`。
- **Text**：`paragraphs[].runs[]`，每个 run 可带 `sizePt/bold/italic/underline/strike/baseline/highlight/link/spacingPt`；段落可带 `align/lineSpacingPct/spaceAfterPt/bullet/level`；页码是 `field:"slideNumber"`。
- **Image**：`{type:"image", url, x,y,w,h, mask:"ellipse", radius, opacity, shadow, focus:[x,y]}`；`focus` 控制 center-crop 保留图片的哪一部分；**URL 只能来自 available images**。
- **Table**：原生可编辑表格，支持 `colWidths/rowHeights/border/padding/colSpan/rowSpan`。
- **Chart**：原生 bar/line/pie/doughnut/scatter/radar 等，支持 series/colors/legend/dataLabels/numberFormat。

设计规则：

- 元素按数组顺序绘制：背景/装饰 shape → image → text；文本绝不能被形状盖住。
- 文本/表格/图表不能出画布；只有无文字/无图片的装饰形状可以出血。
- 有对比/趋势/占比的数字用 chart；行列事实用 table；brief 没给的数据不许编。
- 图标用 path 或预设形状，**绝不用 emoji**。
- 没有可用图片时用排版、颜色、形状构图，**不许放假图片**。

---

## 7. 图片策略（「带图」的关键）

`system.md` 的 Step B：

- 整套新 deck 不需要事先 `image_search`；`generate_deck` 内部按大纲的 `image_queries` 自动搜索，每页最多两张生成图，去重。
- 没有可用图片时，用排版/色块/形状，**不要造假图**。
- 重做单页/给已有页加图时，才需要自己 `image_search`（英文具体场景关键词）→ `image_urls` 或 `insert_web_image`。
- 用户上传的图片：`insert_web_image`/`replace_image` 用 `attachment://<file>`，保留原始字节；**绝不能用 generate_image 重画 logo/照片**。
- 透明图标：`generate_image({transparentBackground:true})`，不要靠提示词写「透明背景」。
- 图片写入 spec 后由渲染层 center-crop；`focus` 决定裁切保留区域。

这套策略是 GenOffice 的「带图」来源：**大纲阶段就规划 image_queries → 系统统一搜索/生成 → page spec 只引用真实 URL → 渲染时裁剪/圆角/遮罩**。

---

## 8. 生成与 QC

- `page-generate.ts` 把 page brief + 风格 + available images 变成一个 LLM 请求，输出单页 JSON spec；失败会带错误再试。
- `page-draft.ts` 在画布上显示「正在生成的页面」草稿；`landGeneratedPages` 最后落页。
- `slide-qc.ts`/`layout-audit.ts` 在生成后做几何/视觉审计（重叠、越界、文字溢出、图片与文字冲突等）；有问题再让模型修，最多两轮；严重时整页回滚。
- 生成过程中 UI 会显示进度卡（风格/大纲/逐页），页面一页页出现在画布上，而不是等整份完成。

---

## 9. 插入功能区

`RibbonInsertTab.tsx` 的组：新建幻灯片（含版式菜单）、表格（8×10 网格 + 自定义对话框）、图片、图标库、3D 模型、形状（预设形状 gallery）、SmartArt、图表、链接、缩放定位、批注、文本框、艺术字、页眉页脚、日期时间、幻灯片编号、公式、视频、音频、屏幕录制。

它背后是完整的 slide model：shape/text/image/table/chart/smartart/media/field；我们当前的 Lightr slide model 只有 text，最近才补了 image/shape。

---

## 10. 我们已仿照的部分（2026-12-13）

- **生成前问卷**：`SlideWizard.vue` 在左侧 AI 面板里问 4 个问题（项目类型、汇报对象、重点内容多选、风格），风格对应 4 套主题（商务深蓝/科技蓝/极简白/暖色活力）。
- **主题先行**：向导提交时先把主题应用到整份 deck（背景/文字色），并写入 `deckTheme`；Agent 后续新增的页面由 `applyThemeToRemote` 自动补背景/文字色。
- **本地模板骨架**：`deckTemplates.ts` 把问卷变成 `DeckSpec`（cover/agenda/content/
  kpi/comparison/timeline/quote/section/closing），再转成 `SlidePage`；封面/目录/
  KPI/对比/时间线/引用/章节页都用主题色 + 形状 + 排版生成，提交问卷后先落页面，
  再让 Agent 基于现有页面补文字（`set_slide_text` 等）。
- **LLM DeckSpec**：`deckPlan.ts` 直接复用设置卡里的模型做一次性补全
  （Rust `lightr_agent_complete`，OpenAI 兼容 / Anthropic），要求模型只返回
  `{pages:[...]}`；解析容忍代码块和寒暄，规整时不认识的 kind 走别名映射，
  上限 12 页 + 自动补封面/结尾，不足 4 页或失败回退本地模板。真实模型实测
  产出 8 页且版式多样（cover/agenda/section/content/timeline/kpi/comparison/closing）。
- **任务提示**：提交后把「主题/对象/重点/风格/骨架说明」拼成 prompt 交给 Lightr Agent；
  `useOfficeAgent` 的 slide system prompt 增加了「封面/目录/正文/总结，标题≤18字，
  要点3–5条，已有页面先补全不要重复 add_slide，不编造数据」。
- **插入能力**：文本框、本机图片、矩形/圆角矩形/椭圆/直线、新幻灯片；图片/形状在 Konva 画布上可拖拽、可删除、选中后四角缩放柄可调整大小；资产条支持形状填充/描边、图片替换、透明度、图层上移/下移，并同步到缩略图与 pptx 导出。
- **跨类型层级**：`layerOrder` 让形状和图片共用一个绘制栈，上移/下移可以跨类型；
  旧页面没有 `layerOrder` 时按形状 → 图片兜底。`slideAssets.ts` 统一了
  Konva 画布、HTML 缩略图/放映、pptx 导出三处的绘制顺序。
- **图片裁剪**：图片按 cover 居中裁剪（Konva `crop` + pptx `sizing: cover`），
  不再拉伸变形；透明度在画布/缩略图/导出一致。
- **公共图库配图**：LLM 每页可产出 `imageQuery`；`deckImages.ts` 只给封面/正文
  最多 4 张配图，Rust `image_search` 先查 Openverse、失败回退 Wikimedia，选横图
  → 下载 → 压到 1280px/JPEG 82 → 插入固定图位。作者/来源/授权同时写进页面小字
  与演讲者备注。实测本机网络 Openverse TLS 不可达（自动冷却跳过），Wikimedia
  可用：4 条结果、1280×960、下载 329KB JPEG。向导里可关闭联网配图；功能区
  「AI 配图」会把当前页标题/要点转成英文关键词，为当前页插一张图。
- **导航修正**：缩略图页码放到卡片内部左下角，红色边框包住整张卡片，活动页自动滚入可视区。
- **保留的差距**：没有图片生成；没有 table/chart/SmartArt/media；没有 Style JSON
  （配色由 4 套主题固定）与布局 QC；配图只有固定图位，缺「按内容避让文字」的
  自动构图；图片还缺手动裁剪焦点/焦点偏移、形状旋转、文本框缩放。

---

## 11. 后续完整仿照的实施顺序

1. **扩 slide model**：table/chart/shape 预设/字段（页码）/z-order/旋转/裁剪；渲染、缩略图、pptx 导出同步。
2. **Style Skill 生成**：LLM 一次调用输出与 GenOffice 同形的 Style JSON；用色板/字体/文字样式/boxes/language 驱动页面。
3. **Outline 生成**：`{core_hook,pages[{title,type,layout,brief,image_queries}]}`；问卷答案作为 context。
4. **Page Spec 生成**：按 Style + brief 出 shape/text/image/table/chart 元素；接入真实图片搜索/生成；无图时用 shapes/typography。
5. **渲染/落页/QC**：逐页草稿、布局审计、几何/视觉 QC、失败回滚。
6. **样式模板**：保存/复用 Style Skill；插入功能区补 table/chart/SmartArt/media。

> 结论：GenOffice 的「好看」不是模型直接写版式，而是 **问卷 → 风格 JSON → 大纲 → 页面 spec → 真实图片 → 布局 QC** 的组合；我们当前已复刻了问卷/主题/插入/导航，下一步应优先补 page spec 与图片管线。
