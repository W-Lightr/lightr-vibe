// 演示文稿级设计状态、逐页视觉方案、统一创作操作与视觉审查契约。
// 本文件只依赖类型与纯字面量，可在浏览器、Tauri 与 Node 测试之间共享。
import type { SlidePage, TemplateProvenance } from './office'
import type { SlideTheme } from '../views/office/components/slideTheme'

/** 与 slideMedia.MediaOptions 结构一致的可持久化素材偏好（含显式视觉复核授权） */
export interface SlideMediaPrefs {
  svg: boolean
  gallery: boolean
  web: boolean
  generate: boolean
  density: 'low' | 'medium' | 'high'
  /** 显式允许把本地渲染截图发给当前视觉模型；默认 false，绝不默认外发截图 */
  visionReview?: boolean
  /** 用户明确选择不配图（此时 svg/gallery/web/generate 全为 false） */
  noImage?: boolean
}

export interface DeckStyleProfile {
  /** ppt-master 风格规范 id，如 consulting-decision */
  styleId: string
  layoutPackIds: string[]
  theme: SlideTheme
  typography: { titleFont: string; bodyFont: string }
  palette: {
    background: string
    surface: string
    text: string
    muted: string
    accent: string
    scrim: string
  }
}

/** 用户显式约束优先于构图建议（对齐 ppt-master plan-core 的 explicit restrictions） */
export interface SlideDesignConstraints {
  noExternalImages?: boolean
  /** 仅当用户明确说“只给封面配图”等时才为 true；不能从模型猜测 */
  onlyCoverImages?: boolean
  keepManualEdits: boolean
  note?: string
}

export interface DeckDesignState {
  provenance: TemplateProvenance
  style: DeckStyleProfile
  constraints: SlideDesignConstraints
  media: SlideMediaPrefs
  assetPreferences: {
    preferredSources: string[]
    reusedCredits: string[]
  }
  /** 已使用过的模板 layoutRef（按文稿顺序），用于控制构图重复 */
  usedCompositions: string[]
  /** 历史文稿缺少设计规范时从现有页面推断 */
  inferred: boolean
  updatedAt: number
}

export type VisualIntent =
  | 'hook'
  | 'context'
  | 'claim'
  | 'evidence'
  | 'comparison'
  | 'process'
  | 'data'
  | 'quote'
  | 'transition'
  | 'action'

export type VisualTreatment =
  | 'full-bleed-scrim'
  | 'side-bleed'
  | 'side-scrim'
  | 'asymmetric-split'
  | 'framed'
  | 'triptych'
  | 'chart-focus'
  | 'table-focus'
  | 'comparison-grid'
  | 'kpi-grid'
  | 'timeline'
  | 'statement'
  | 'whitespace'
  | 'core'

export interface SlideImagePlan {
  purpose: 'atmosphere' | 'evidence' | 'context' | 'illustration' | 'subject'
  query: string
  /** 目标画面比例，如 16:9、1:1、4:5、0.8:1（用 width/height 数值字符串或宽:高） */
  aspect: string
  crop: 'cover' | 'contain' | 'focus-left' | 'focus-right'
  /** permitted-media 只有在用户开启图库/联网/生图后才允许外部请求 */
  sourcePreference: 'permitted-media' | 'local-svg' | 'none'
  /** 960×540 画布上的文字安全区 */
  textRegion: { x: number; y: number; width: number; height: number }
  scrimOpacity: number
}

export interface SlideVisualPlan {
  pageId?: string
  /** 在当前生成批次内的 0-based 下标 */
  pageIndex: number
  intent: VisualIntent
  claim: string
  visualFocus: string
  /** ppt-master 布局 assetId，如 editorial_bleed:hero_full */
  layoutRef: string
  layoutFamily: string
  treatment: VisualTreatment
  needsImage: boolean
  useLocalSvg: boolean
  image?: SlideImagePlan
  nativeChart: boolean
  nativeTable: boolean
  nativeSmartart: boolean
  /** 局部重设计时需保留的对象 ID 或语义 */
  preserve: string[]
  /** 手工改过的原文（局部重设计默认不得覆盖） */
  preserveTexts: string[]
  whitespace: 'generous' | 'balanced' | 'dense'
  reason: string
}

export type SlideOperationKind = 'create' | 'continue' | 'insert' | 'redesign' | 'review' | 'direct' | 'image'

/** 统一创作入口输入：普通对话、功能区与 MCP 新增页请求都归一为该契约 */
export interface SlideOperationContext {
  kind: SlideOperationKind
  deckId: string
  operationId: string
  instruction: string
  /** 目标页稳定 ID（重设计/局部审查） */
  targetPageIds?: string[]
  /** 插入位置之前的锚点页稳定 ID；null 表示插到最前 */
  afterPageId?: string | null
  /** 显式插入下标（0-based，无锚点时生效） */
  insertIndex?: number
  /** 调用方观察到的文稿快照版本 */
  snapshotUpdatedAt?: number | null
  /** 来自 MCP 委派请求时的请求 ID，用于确认后回执去重 */
  requestId?: string
  /** 用户明确要求空白页时保留直接插入空白页行为 */
  explicitBlank?: boolean
}

/** 传给 SlideEditor.commitPage 的单页原子提交元数据 */
export interface CommitPageMeta {
  mode: 'create' | 'append' | 'insert' | 'replace'
  operationId: string
  /** 在当前文稿中的目标位置（0-based） */
  targetIndex: number
  beforeId?: string | null
  afterId?: string | null
  /** replace 时用于检测手工修改的原文稿页面 */
  expectedPage?: SlidePage
  expectedUpdatedAt?: number
  layoutFamily?: string
  /** 保留在文稿草稿中的整份设计规范 */
  design?: DeckDesignState
}

export interface SlideEditorDeckApi {
  getSlides?: () => SlidePage[]
  getActiveSlideId?: () => string
  getDesign?: () => DeckDesignState | null
  updateDesign?: (design: DeckDesignState) => void
  getSnapshotUpdatedAt?: () => number | null
}

export type ReviewIssueKind = 'occlusion' | 'contrast' | 'overflow' | 'repetition' | 'off-canvas' | 'asset' | 'vision'

export interface SlideReviewIssue {
  /** 1-based 页码，定位到具体页 */
  pageNumber: number
  pageId: string
  kind: ReviewIssueKind
  severity: 'error' | 'warning'
  message: string
  targetIds?: string[]
  source: 'rule' | 'vision'
}

export interface SlideReviewSnapshot {
  captured: boolean
  thumbnails: { pageId: string; pageNumber: number; dataUrl: string }[]
  contactSheet?: string
}

export interface DeckReviewReport {
  pagesChecked: number
  /** 存在问题的具体 1-based 页码（去重升序） */
  pageNumbers: number[]
  issues: SlideReviewIssue[]
  ruleScope: string[]
  screenshotCaptured: boolean
  visualModelUsed: boolean
  /** 明确说明是否做了视觉模型截图审查；未做时绝不声称已完成 */
  visualModelNote: string
  rounds: number
  repairedPages: number[]
  unresolvedPages: number[]
  before?: SlideReviewSnapshot
  after?: SlideReviewSnapshot
}
