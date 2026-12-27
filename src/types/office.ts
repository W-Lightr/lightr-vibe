// Office 文档创作领域类型：模式、草稿与展示元数据集中定义，避免组件内重复字面量。
// why: 后续 Word / 表格 / 演示会各自扩展，但模式枚举先保持最小稳定集合。

import type { JSONContent } from '@tiptap/core'
import type { OoxmlFormatOp } from '../services/officeOoxml'

export type OfficeMode = 'doc' | 'sheet' | 'slide'

/** 文档窗口视图：首页（最近 / 收藏）或某个具体编辑器 */
export type OfficeView = 'home' | OfficeMode

/** 最近文件和已打开标签均按 id 定位，kind 仅决定编辑器类型。 */
export interface OfficeRecentEntry {
  path?: string
  /** 文档 id：草稿按 id 存，最近列表与编辑器用它定位同一份文件 */
  id: string
  kind: OfficeMode
  title: string
  updatedAt: number
  starred: boolean
}

/** 页面设置：字号单位为 twips（1 英寸 = 1440） */
export interface PageSetup {
  widthTwips: number
  heightTwips: number
  marginTop: number
  marginRight: number
  marginBottom: number
  marginLeft: number
  orientation: 'portrait' | 'landscape'
}

/** Word 文档草稿：Tiptap JSON 是编辑器视图；docx 来源与导入基线一并保存（v2），v3 起带补丁栈。 */
export interface OfficeDocDraft {
  /** 1 = 旧草稿；2 = 带 docx 来源/基线；3 = 带补丁栈（原文件 + ops 重放） */
  version: 1 | 2 | 3
  title: string
  content: JSONContent
  updatedAt: number
  /** v2 起随草稿保存页面设置；旧草稿缺省时用 A4 默认值 */
  pageSetup?: PageSetup
  /** v2：原 docx 绝对路径（桌面端打开时记录） */
  sourcePath?: string
  /** v2：导入时的块文本基线（按顶层段落/标题顺序） */
  blockTexts?: string[]
  /** v2：导入时每块的生效字体/字号基线 */
  blockFormats?: Array<{ font: string | null; sizePt: number | null }>
  /** v2：导入时文档里的表格块下标（检测表格被删除等结构改动） */
  blockTables?: number[]
  imageBaseline?: Array<{ part: string; width: number; height: number }>
  /** v3：相对 sourcePath 的补丁栈（重开时优先重放，恢复成 docx 真相） */
  ops?: OoxmlFormatOp[]
  /** 待应用的 docx 级补丁（页眉页脚/脚注/批注/修订），导出保真副本时统一应用 */
  sourceOps?: OoxmlFormatOp[]
  /** 页眉/页脚文本（编辑器实时渲染，AI 可改） */
  headerText?: string
  footerText?: string
  /** 导入时页眉/页脚段落（保真补丁定位用） */
  headerParagraphs?: Array<{ part: string; index: number; text: string }>
  footerParagraphs?: Array<{ part: string; index: number; text: string }>
  /** 导入时的脚注/尾注与批注（只读预览） */
  notePreview?: Array<{ kind: string; id: string; index: number; text: string }>
  commentPreview?: Array<{ id: string; author: string | null; index: number; text: string }>
  /** Word 原稿页数（docProps/app.xml），用于校验分页 */
  expectedPages?: number
}

/** 幻灯片文本元素（与 Rust SlideDeckState 的 camelCase 字段一致） */
export interface SlideTextElement {
  id: string
  x: number
  y: number
  width: number
  text: string
  fontSize: number
  fill: string
  /** 字体族；旧快照没有时按 Arial 渲染 */
  fontFamily?: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
  align?: 'left' | 'center' | 'right'
}

/** 幻灯片图片元素：本地文件以 dataURL 存进草稿和快照 */
export interface SlideImageElement {
  id: string
  src: string
  /** 图片来源与授权说明，导出时写入演讲者备注。 */
  credit?: string
  x: number
  y: number
  width: number
  height: number
  /** 0..1，缺省 1 */
  opacity?: number
  /** 裁切策略：默认 cover；contain 对应 ppt-master 的 no-crop 完整展示 */
  fit?: 'cover' | 'contain'
}

/** 幻灯片形状：矩形 / 圆角矩形 / 椭圆 / 直线 */
export interface SlideShapeElement {
  id: string
  kind: 'rect' | 'roundRect' | 'ellipse' | 'line'
  x: number
  y: number
  width: number
  height: number
  fill: string
  stroke?: string
  strokeWidth?: number
  radius?: number
  /** 0..1，缺省 1 */
  opacity?: number
}

/** 幻灯片表格元素 */
export interface SlideTableElement {
  id: string
  x: number
  y: number
  width: number
  height: number
  rows: number
  cols: number
  /** 行优先的单元格文本 */
  cells: string[][]
  /** 首行是否按表头样式渲染 */
  header?: boolean
  fontSize?: number
  fill?: string
  textColor?: string
  borderColor?: string
  headerFill?: string
  headerTextColor?: string
}

/** 幻灯片图表元素 */
export interface SlideChartSeries {
  name: string
  values: number[]
}

export interface SlideChartElement {
  id: string
  x: number
  y: number
  width: number
  height: number
  kind: 'bar' | 'line' | 'pie'
  title?: string
  categories: string[]
  series: SlideChartSeries[]
  /** 系列颜色；缺省用内置调色板 */
  colors?: string[]
  background?: string
  textColor?: string
  axisColor?: string
  fontSize?: number
  legend?: boolean
  /** 柱状图是否堆叠 */
  stacked?: boolean
  /** 是否显示数值标签（饼图显示百分比） */
  showValues?: boolean
}

/** 幻灯片 SmartArt 元素 */
export type SlideSmartArtKind = 'process' | 'cycle' | 'hierarchy' | 'list'

export interface SlideSmartArtNode {
  title: string
  desc?: string
}

export interface SlideSmartArtElement {
  id: string
  x: number
  y: number
  width: number
  height: number
  kind: SlideSmartArtKind
  nodes: SlideSmartArtNode[]
  colors?: string[]
  textColor?: string
  fontWeight?: number
  fontSize?: number
}

/** 模板与设计规范出处，随页面与文稿设计状态持久化，便于离线追溯版本 */
export interface TemplateProvenance {
  source: 'ppt-master' | 'inferred' | 'legacy'
  styleId: string
  repository: string
  version: string
  commit: string
  shortCommit: string
  license: string
  licensePath: string
}

/** 局部降级记录：保留原因与原始片段，界面可见且可回退 */
export interface SlideFallbackRecord {
  id: string
  kind: 'raster' | 'native-approx' | 'legacy-template' | 'local-illustration'
  reason: string
  x: number
  y: number
  width: number
  height: number
  /** 降级元素的受限 SVG 片段（不含脚本/外链），用于回退或重试 */
  sourceSvg?: string
  /** 回退时可恢复或移除的元素 ID */
  replaceAssetIds: string[]
}

/** 页面级创作元数据：随 SlidePage JSON 在草稿与 Rust 快照中原样往返 */
export interface SlidePageDesignMeta {
  layoutRef: string
  layoutFamily: string
  styleId: string
  provenance: TemplateProvenance
  templateSha256?: string
  svgSource: 'ppt-master-template' | 'agent-svg' | 'composed-svg' | 'legacy'
  fallbacks: SlideFallbackRecord[]
  visualSummary?: string
}

/** 单页幻灯片 */
export interface SlidePage {
  id: string
  title: string
  elements: SlideTextElement[]
  /** 装饰形状层：背景之上、图片与文本之下 */
  shapes?: SlideShapeElement[]
  /** 图片层：画在背景之上、文本之下 */
  images?: SlideImageElement[]
  /** 表格层 */
  tables?: SlideTableElement[]
  /** 图表层 */
  charts?: SlideChartElement[]
  /** SmartArt 层 */
  smartarts?: SlideSmartArtElement[]
  /** 形状/图片/表格/图表/SmartArt 共用的绘制顺序（从下到上） */
  layerOrder?: string[]
  /** 演讲者备注，随草稿和 pptx 保存 */
  notes?: string
  /** 页面背景色；旧快照没有时白色 */
  background?: string
  /** 视觉来源、模板版本与降级记录（旧页面可缺省） */
  design?: SlidePageDesignMeta
}

/** 幻灯片 deck 快照：前端与 Lightr Agent 共享 */
export interface SlideDeckSnapshot {
  deckId: string
  slides: SlidePage[]
  activeSlideId: string
  updatedAt: number
  /** 服务端单调递增内容版本（旧快照可缺省为 0） */
  revision?: number
  /** 文稿级已确认设计规范（主题、模板版本、素材偏好、限制） */
  design?: unknown
}

/** 活动工作表快照：values 为二维数组，行列从 0 开始 */
export interface SheetSnapshot {
  sheetId: string
  sheetName: string
  values: unknown[][]
  updatedAt: number
}

export interface OfficeModeOption {
  value: OfficeMode
  label: string
  description: string
}

export const OFFICE_MODES: OfficeModeOption[] = [
  { value: 'doc', label: '文档', description: '写作与排版' },
  { value: 'sheet', label: '表格', description: '数据与公式' },
  { value: 'slide', label: '演示', description: '幻灯片与讲稿' },
]
