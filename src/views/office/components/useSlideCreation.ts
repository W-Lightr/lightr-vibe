import { computed, onBeforeUnmount, onMounted, reactive, ref, type Ref } from 'vue'
import type { OfficeAgentMessage } from '../../../composables/useOfficeAgent'
import { slideCreationKey } from '../../../services/officeDrafts'
import { flushSlideCache, readSlideCache, writeSlideCache } from '../../../services/slideCache'
import { officeReferencePrompt, type OfficeReference } from '../../../services/officeReferences'
import {
  ackSlideDesigns,
  completeSlideDesigns,
  listPendingSlideDesigns,
  onSlideDesignRequest,
  type SlideDesignRequestPayload,
} from '../../../services/officeService'
import type { SlidePage, SlideTextElement } from '../../../types/office'
import type {
  CommitPageMeta,
  DeckDesignState,
  DeckReviewReport,
  SlideOperationContext,
  SlideVisualPlan,
} from '../../../types/slideDesign'
import { createId } from '../../../utils/id'
import type { DeckSpec, SlideSpec } from './deckTemplates.ts'
import {
  formatMediaFailure, mediaAvailability, mediaSourceLabel, primaryMediaFailure, resolveMedia,
  type MediaFailure, type MediaOptions, type SlideMedia,
} from './slideMedia'
import { defaultMedia, parseVisualConstraints, planSlideVisuals } from './slideVisualPlan.ts'
import { batchCount, buildDesignedDeck, customTheme, sanitizePublicSlideText, templateChoices } from './slideDesign.ts'
import { planAdditionalPages, planConversation, planRedesignPages, composeAgentPageSvg, slideSpecFromCanvasPage } from './slidePlanner'
import { composeTemplateSvg, compileTemplatePage, getLayoutAsset, LAYOUT_ASSET_MAP, plannedPictureSize, aspectNumber, styleSpecExcerpt, pptMasterProvenance } from './pptMaster.ts'
import { buildDeckDesignState, inferDeckDesign, mergeUsedCompositions } from './slideDesignState.ts'
import { IMAGE_SOURCE_QUESTION, isVisionDenyInstruction, parseImageSourceReply, routeSlideIntent, type SlideIntentDecision } from './slideIntent.ts'
import { avoidOverlapForText, RULE_ONLY_NOTE, runVisualReview } from './slideReview.ts'
import { qcSlidePages } from './slideQc.ts'
import type { SlideTheme } from './slideTheme'

export type Stage = 'conversation' | 'outlining' | 'outline' | 'template' | 'imagesource' | 'preview' | 'generating' | 'paused' | 'review' | 'done'

/**
 * 提交回调：前 5 个参数保持向后兼容（第 2 个 index 为目标页在整稿中的预期下标）；
 * 新统一契约通过第 6 个 meta 传递 mode、稳定邻接 ID、operationId 与冲突保护基线。
 */
export type CommitPage = (
  page: SlidePage,
  index: number,
  runId: string,
  expected?: SlidePage,
  theme?: SlideTheme,
  meta?: CommitPageMeta,
) => Promise<void>

export interface SlideCreationHooks {
  getSlides?: () => SlidePage[]
  getActiveSlideId?: () => string
  getDesign?: () => DeckDesignState | null
  updateDesign?: (design: DeckDesignState) => void
  getSnapshotRevision?: () => number | null
  isEditorActive?: () => boolean
  /** 测试可注入素材解析器，验证无外部图片版零外部请求 */
  resolveMediaFn?: typeof resolveMedia
  /** 测试可注入审查器 */
  runReviewFn?: typeof runVisualReview
}

interface DraftOperation {
  kind: 'create' | 'continue' | 'insert' | 'redesign'
  mode: CommitPageMeta['mode']
  operationId: string
  instruction: string
  targetPageIds: string[]
  afterPageId?: string | null
  insertIndex?: number
  expectedPages: Record<string, SlidePage>
  plannedPageIds: string[]
  committedPageIds: string[]
  styleReused: boolean
  requestId?: string
}

interface Draft {
  media: MediaOptions
  /** 用户是否已在独立图片来源步骤（或本批显式指令）明确确认图片来源；默认 false，未确认前禁止样页与生成 */
  mediaConfirmed: boolean
  usedMedia: Record<number, string>
  batch: number
  stage: Stage
  spec: DeckSpec | null
  design: DeckDesignState | null
  operation: DraftOperation | null
  handledRequestIds: string[]
  reviewReport: DeckReviewReport | null
  runId: string
  progress: number
  history: string[]
  transcript: OfficeAgentMessage[]
  issues: string[]
  note: string
}

function newOperationId(): string {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  } catch {
    // fallback below
  }
  return `${createId('op')}-${Date.now().toString(36)}`
}

function fresh(): Draft {
  return {
    media: defaultMedia(), mediaConfirmed: false, usedMedia: {}, batch: 0, stage: 'conversation', spec: null,
    design: null, operation: null, handledRequestIds: [], reviewReport: null,
    runId: createId('author'), progress: 0, history: [], transcript: [], issues: [], note: '',
  }
}

const SAVE_ERROR_MESSAGE = '创作进度保存失败，请检查本地磁盘空间或权限后重试保存。'
const RESTORE_ERROR_MESSAGE = '读取本地创作进度失败，请点击“重试读取”。'

function parseDraft(raw: string | null): Draft {
  try {
    const value = JSON.parse(raw || 'null') as (Draft & { searchImages?: boolean }) | null
    if (!value?.runId || !Array.isArray(value.transcript)) return fresh()
    value.media = { ...defaultMedia(), ...(value.media ?? {}), web: value.media?.web ?? value.searchImages === true }
    // 截图外发勾选不随刷新/重开自动恢复：仅当前会话内重新显式勾选才用于本轮生成复核。
    value.media.visionReview = false
    // 旧草稿无显式图片来源确认记录视为“缺失选择”（需先问）；已明确确认过的保留供续写沿用
    value.mediaConfirmed = value.mediaConfirmed === true
    value.usedMedia ??= {}
    value.design ??= null
    if (value.design?.media) value.design.media = { ...value.design.media, visionReview: false }
    value.operation ??= null
    value.handledRequestIds ??= []
    value.reviewReport ??= null
    if (value.operation) {
      value.operation.committedPageIds ??= []
      value.operation.plannedPageIds ??= []
      value.operation.expectedPages ??= {}
    }
    if (value.stage === 'generating' || value.stage === 'review') value.stage = 'paused'
    if (value.stage === 'outlining') value.stage = value.spec ? 'outline' : 'conversation'
    if (value.stage === 'preview' && !value.mediaConfirmed) value.stage = 'imagesource'
    return value as Draft
  } catch {
    return fresh()
  }
}

function fullUuidFallback(prefix: string): string {
  const id = newOperationId().replace(/[^a-zA-Z0-9_-]/g, '')
  return `${prefix}-${id}`.slice(0, 96)
}

export function useSlideCreation(
  resourceId: string,
  messages: Ref<OfficeAgentMessage[]>,
  commit: CommitPage | undefined,
  hooks: SlideCreationHooks = {},
) {
  const key = slideCreationKey(resourceId)
  const state = reactive(fresh())
  const live = ref<DeckSpec | null>(null)
  const samples = ref<SlidePage[]>([])
  const running = ref(false)
  const reviewing = ref(false)
  const hydrated = ref(!commit)
  const restoring = ref(false)
  const restoreError = ref('')
  const saveError = ref('')
  const savingRetry = ref(false)
  let ready: Promise<void> = Promise.resolve()
  const busy = computed(() => running.value || reviewing.value || !hydrated.value)
  const error = ref('')
  const visible = computed(() => !!commit && (restoring.value || !!restoreError.value || state.history.length > 0 || state.transcript.length > 0 || !!error.value || busy.value || state.stage !== 'conversation'))
  const active = computed(() => visible.value && state.stage !== 'done')
  const lastReview = ref<DeckReviewReport | null>(null)
  let pending: AbortController | undefined
  let unlistenDesign: (() => void) | null = null
  let disposed = false
  let lastAction = ''
  let restoreRun = 0
  let saveSeq = 0
  let failedStart: {
    kind: 'continue' | 'insert' | 'redesign'
    instruction: string
    init: Parameters<typeof startOperation>[2]
  } | null = null
  let internalSlides: SlidePage[] = []
  let plansCache: { signature: string; plans: SlideVisualPlan[] } | null = null
  const prepared = new Map<number, SlidePage>()

  async function restoreDraft(): Promise<void> {
    if (!commit || disposed || hydrated.value || restoring.value) return
    const run = ++restoreRun
    restoring.value = true
    restoreError.value = ''
    try {
      const raw = await readSlideCache(key)
      if (disposed || run !== restoreRun) return
      const restored = parseDraft(raw)
      Object.assign(state, restored)
      messages.value.push(...restored.transcript)
      lastReview.value = restored.reviewReport
      hydrated.value = true
      error.value = ''
      void drainPendingDesigns()
    } catch {
      if (disposed || run !== restoreRun) return
      restoreError.value = RESTORE_ERROR_MESSAGE
    } finally {
      if (!disposed && run === restoreRun) restoring.value = false
    }
  }

  function retryRestore(): Promise<void> {
    if (!commit || disposed || hydrated.value || restoring.value) return Promise.resolve()
    ready = restoreDraft()
    return ready
  }

  function serializeDraft(): string {
    // 图片仅由编辑器草稿保存，避免重复写入大尺寸 data URL；审查缩略图保留改造前后小图，去掉大图拼版。
    return JSON.stringify(state, (field, value) => {
      if (field === 'imageSrc' || field === 'imageCredit') return undefined
      if (field === 'contactSheet') return undefined
      return value
    })
  }

  function persist() {
    if (!commit || disposed || !hydrated.value) return
    let payload: string
    try {
      payload = serializeDraft()
    } catch {
      saveError.value = SAVE_ERROR_MESSAGE
      return
    }
    const seq = ++saveSeq
    void writeSlideCache(key, payload).then(() => {
      if (!disposed && seq === saveSeq) saveError.value = ''
    }).catch(() => {
      if (!disposed && seq === saveSeq) saveError.value = SAVE_ERROR_MESSAGE
    })
  }

  async function retrySave(): Promise<void> {
    if (!commit || disposed || !hydrated.value || savingRetry.value) return
    savingRetry.value = true
    let payload: string
    try {
      payload = serializeDraft()
    } catch {
      savingRetry.value = false
      saveError.value = SAVE_ERROR_MESSAGE
      return
    }
    const seq = ++saveSeq
    try {
      await writeSlideCache(key, payload)
      await flushSlideCache(key)
      if (!disposed && seq === saveSeq) saveError.value = ''
    } catch {
      if (!disposed && seq === saveSeq) saveError.value = SAVE_ERROR_MESSAGE
    } finally {
      savingRetry.value = false
    }
  }

  function say(role: 'assistant' | 'user', content: string) {
    const message: OfficeAgentMessage = { id: createId('slide-chat'), role, content, tools: [], status: 'done' }
    messages.value.push(message)
    state.transcript.push(message)
  }

  function currentSlides(): SlidePage[] {
    const external = hooks.getSlides?.()
    if (external) return external
    return internalSlides
  }

  function applyInternalCommit(page: SlidePage, targetIndex: number, mode: CommitPageMeta['mode'], targetId?: string) {
    if (hooks.getSlides) return
    const next = internalSlides.slice()
    if (mode === 'create') {
      next.splice(0, next.length, page)
    } else if (mode === 'replace') {
      const idx = targetId ? next.findIndex(p => p.id === targetId) : targetIndex
      if (idx >= 0) next[idx] = page
    } else {
      next.splice(Math.min(Math.max(0, targetIndex), next.length), 0, page)
    }
    internalSlides = next
  }

  function invalidatePlans() {
    plansCache = null
    prepared.clear()
  }

  function resetBatchIds() {
    // 更换设计、媒体或大纲会产生一批新任务标识；付费生图与截图外发授权需本轮重新显式勾选后才允许。
    state.media = { ...state.media, generate: false, visionReview: false }
    state.usedMedia = {}
    prepared.clear()
    samples.value = []
    state.progress = 0
    state.issues = []
    state.runId = newOperationId()
    plansCache = null
    if (state.operation) {
      state.operation.operationId = state.runId
      state.operation.committedPageIds = []
      if (state.operation.mode !== 'replace') {
        const n = state.spec?.pages.length ?? 0
        state.operation.plannedPageIds = Array.from({ length: n }, (_, i) => `${state.runId}-p${i}`)
      }
    }
  }

  function ensureDesignForExisting(themeOverride?: SlideTheme): DeckDesignState {
    const slides = currentSlides()
    const existing = hooks.getDesign?.() ?? state.design
    const base = existing && !existing.inferred
      ? existing
      : inferDeckDesign(slides, themeOverride ?? existing?.style.theme ?? state.spec?.theme ?? null, state.media)
    const theme = themeOverride ?? base.style.theme
    const styleId = theme.styleId ?? base.style.styleId
    const merged: DeckDesignState = {
      ...base,
      style: { ...base.style, styleId, theme: { ...theme } },
      media: { ...state.media },
      inferred: existing && !existing.inferred ? base.inferred : base.inferred,
    }
    state.design = merged
    state.media = { ...state.media }
    hooks.updateDesign?.(merged)
    return merged
  }

  function check(signal: AbortSignal) {
    if (disposed || signal.aborted) throw new Error('已暂停')
  }

  /** 视觉方案按当前 spec/media/constraints 缓存一次，保证样页与成稿用同一 plan 与版式。 */
  function visualPlansForCurrent(): SlideVisualPlan[] {
    const spec = state.spec
    if (!spec) return []
    const constraints = state.design?.constraints ?? { keepManualEdits: true }
    const signature = JSON.stringify([
      state.runId, spec.pages.map(p => `${p.pageId}|${p.kind}|${p.title}|${p.layout ?? ''}|${p.imageSrc ? 'img' : ''}`),
      state.media, constraints, state.operation?.kind,
    ])
    if (plansCache?.signature === signature) return plansCache.plans
    const existingLayouts = state.operation && state.operation.kind !== 'create'
      ? currentSlides().map(p => p.design?.layoutRef ?? '').filter(Boolean)
      : []
    // 局部重设计把目标页原布局放到避让列表末尾（最近使用窗口内），促使选择不同构图。
    if (state.operation?.mode === 'replace') {
      for (const id of state.operation.targetPageIds) {
        const t = currentSlides().find(s => s.id === id)
        if (t?.design?.layoutRef) existingLayouts.push(t.design.layoutRef)
      }
    }
    const plans = planSlideVisuals(spec, state.media, { constraints, existingLayouts })
    plansCache = { signature, plans }
    return plans
  }

  /** 预计算图片画框逻辑宽高（与编译器画框严格同一函数），用于把素材精确裁到同一比例。 */
  function pictureBoxForPlan(plan: SlideVisualPlan): { width: number; height: number } | undefined {
    const layoutRef = plan.layoutRef
    const info = LAYOUT_ASSET_MAP[layoutRef]
    if (!info || info.pictureSlots === 0) return undefined
    const aspect = aspectNumber(plan.image?.aspect)
    const size = plannedPictureSize(layoutRef, aspect)
    return size ?? undefined
  }

  async function resolveVisualSource(
    item: SlideSpec,
    plan: SlideVisualPlan,
    localIndex: number,
    signal: AbortSignal,
  ): Promise<{ src?: string; credit?: string; note?: string }> {
    const box = pictureBoxForPlan(plan)
    const options = { ...state.media }
    const constraints = state.design?.constraints
    if (constraints?.noExternalImages || plan.image?.sourcePreference === 'local-svg') {
      if (options.svg || plan.useLocalSvg) {
        const local = await tryLocalIllustration(item, localIndex, box)
        if (local) return { ...local, note: '使用本地 SVG 插画（未发起外部图片请求）' }
      }
      return { note: '无外部素材，已使用纯文字原生构图' }
    }

    const used = new Set(Object.entries(state.usedMedia)
      .filter(([k]) => Number(k) !== localIndex).map(([, id]) => id))
    state.note = `正在为第 ${localIndex + 1} 页准备配图…`
    const query = plan.image?.query || item.imageQuery?.trim() || item.title
    const canExternal = options.generate || options.gallery || options.web
    const loader = hooks.resolveMediaFn ?? resolveMedia
    const failures: MediaFailure[] = []
    let asset: SlideMedia | null = null
    if (canExternal && query) {
      try {
        asset = await loader(
          query, options, `${state.runId}-${localIndex}`, used, signal, item.title, failures,
        )
      } catch (cause) {
        if (signal.aborted) throw cause
        const raw = cause instanceof Error ? cause.message : String(cause)
        failures.push({
          source: options.generate ? 'generate' : options.gallery ? 'gallery' : 'web',
          retryable: false,
          reason: sanitizePublicSlideText(raw) || '配图请求失败',
          advice: '请检查对应图片来源配置后重试；本次已继续生成其他页面',
        })
      }
    }
    check(signal)

    const primaryFailure = primaryMediaFailure(failures, options)
    const failureSummary = primaryFailure ? formatMediaFailure(primaryFailure) : ''

    const { fitSlideImage } = await import('./slideIllustration.ts')
    if (asset) {
      try {
        const cropMode = plan.image?.crop === 'contain' ? 'contain' : 'cover'
        const fitted = await fitSlideImage(asset.src, item, box, cropMode)
        state.usedMedia[localIndex] = asset.id
        const note = primaryFailure
          ? `${failureSummary}；已回退为${mediaSourceLabel(asset.source)}来源`
          : (options.generate && asset.source !== 'generate' ? '生图未成功，已选择其他许可来源' : undefined)
        return { src: fitted, credit: asset.credit, ...(note ? { note } : {}) }
      } catch {
        // 下载解码失败继续尝试本地插画/无图重排。
      }
    }

    if (options.svg || plan.useLocalSvg) {
      const local = await tryLocalIllustration(item, localIndex, box)
      if (local) {
        return {
          ...local,
          note: primaryFailure
            ? `${failureSummary}；已回退为本地 SVG 插画`
            : (canExternal ? '未找到合适的外部图片，已使用本地 SVG 插画' : undefined),
        }
      }
    }
    if (canExternal && !asset) {
      return {
        note: primaryFailure
          ? `${failureSummary}；未找到其他可用素材，已回退为无图版式`
          : '没有找到合适的许可素材，已重新按无图版式构图',
      }
    }
    return {}
  }

  async function tryLocalIllustration(item: SlideSpec, index: number, box?: { width: number; height: number }): Promise<{ src: string; credit: string } | null> {
    try {
      const { illustrateSlide, fitSlideImage } = await import('./slideIllustration.ts')
      const spec = state.spec ?? ({ topic: item.title, theme: itemTheme(), pages: [item] } as DeckSpec)
      const raw = await illustrateSlide({ ...spec, pages: spec.pages.map((p, i) => (i === index ? item : p)) }, Math.min(index, spec.pages.length - 1))
      if (!box) return { src: raw, credit: '本地 SVG 插画' }
      // 裁到模板画框的精确整数比例，保证图片与框严格一致
      const fitted = await fitSlideImage(raw, item, box, 'cover')
      return { src: fitted, credit: '本地 SVG 插画' }
    } catch {
      return null
    }
  }

  function itemTheme(): SlideTheme {
    return state.design?.style.theme ?? state.spec?.theme ?? { key: 'minimal', name: '极简白', background: '#ffffff', text: '#1f2328', accent: '#185abd', surface: '#f3f6fb', muted: '#6b7077' }
  }

  function defaultBatchItem(item: SlideSpec, plan: SlideVisualPlan, visualSrc?: { src?: string; credit?: string }): SlideSpec {
    const next: SlideSpec = { ...item }
    if (visualSrc?.src) {
      next.imageSrc = visualSrc.src
      next.imageCredit = visualSrc.credit
      if (plan.treatment === 'full-bleed-scrim' || plan.treatment === 'side-scrim') next.layout = 'image-full'
      else if (LAYOUT_ASSET_MAP[plan.layoutRef]?.layoutKey === 'picture_caption') next.layout = 'image-left'
      else next.layout = 'image-right'
    } else {
      next.layout = 'text'
    }
    return next
  }

  async function buildAgentRefinedPage(
    item: SlideSpec,
    plan: SlideVisualPlan,
    pageId: string,
    signal: AbortSignal,
  ): Promise<{ page: SlidePage; usedAgentSvg: boolean; agentFallbackNote?: string }> {
    const spec = state.spec
    if (!spec) throw new Error('缺少生成大纲')
    const theme = itemTheme()
    const box = pictureBoxForPlan(plan)
    const pictureAspect = box ? box.width / box.height : undefined
    // 参考骨架来自真实模板组合的受限 SVG（本身已可完整呈现），供 Agent 按需精修。
    const referenceSvg = safeReferenceSvg(plan.layoutRef, item, plan, theme, Boolean(item.imageSrc))
    const styleId = spec.styleId || spec.theme.styleId || state.design?.style.styleId || 'consulting-decision'
    const wantsAgentSvg = shouldTryAgentSvg(item, plan)
    const runIdAtStart = state.runId
    let svgOverride: string | undefined
    if (wantsAgentSvg) {
      const agentSvg = await composeAgentPageSvg(
        { spec: { ...spec, theme, styleId }, item, plan, referenceSvg, styleId },
        signal,
        { timeoutMs: 45_000, isStale: () => disposed || state.runId !== runIdAtStart },
      )
      check(signal)
      svgOverride = agentSvg?.svg
    }

    const attemptCompile = async (overrideSvg?: string) => compileTemplatePage({
      item,
      spec: { ...spec, theme, styleId },
      pageId,
      idPrefix: pageId,
      theme,
      styleId,
      plan,
      ...(pictureAspect ? { pictureAspect } : {}),
      ...(overrideSvg ? { svgOverride: overrideSvg, svgSource: 'agent-svg' } : { svgSource: 'composed-svg' }),
      rasterizeComplex: defaultRasterizer(),
    })

    if (svgOverride) {
      try {
        const agentPage = await attemptCompile(svgOverride)
        const qc = qcSlidePages([agentPage.page])
        const p = qc.pages[0]
        const nativeDataOk = (!item.chart || (p.charts?.length ?? 0) > 0) && (!item.table || (p.tables?.length ?? 0) > 0)
        const imageOk = !item.imageSrc || (p.images?.length ?? 0) > 0
        const severe = qc.issues.length > 0
        if (p.elements.length > 0 && nativeDataOk && imageOk && !severe && !p.design?.fallbacks.some(f => f.kind === 'legacy-template')) {
          p.design!.svgSource = 'agent-svg'
          return { page: p, usedAgentSvg: true }
        }
      } catch {
        // Agent SVG 转换或校验失败：落入本地模板编译，绝不提交坏页面。
      }
      const fallback = await attemptCompile(undefined)
      const qc = qcSlidePages([fallback.page])
      qc.pages[0].notes = [qc.pages[0].notes, '降级说明：Agent 自定义 SVG 未通过安全/几何/原生对象校验，已使用同模板原生构图，版式与数据完整保留。'].filter(Boolean).join('\n')
      return {
        page: qc.pages[0],
        usedAgentSvg: false,
        agentFallbackNote: `第 ${plan.pageIndex + 1} 页「${item.title}」自定义 SVG 未通过校验或超时，已自动采用同模板原生构图（可正常编辑与导出）`,
      }
    }

    if (wantsAgentSvg) {
      // composeAgentPageSvg 对脚本/外链/非法几何/超时/过期响应 fail-closed 返回 null：同样记录可见的降级说明。
      const fallback = await attemptCompile(undefined)
      const qc = qcSlidePages([fallback.page])
      qc.pages[0].notes = [qc.pages[0].notes, '降级说明：Agent 自定义 SVG 未通过安全检查或已超时/过期，已使用原生模板构图完整呈现。'].filter(Boolean).join('\n')
      return {
        page: qc.pages[0],
        usedAgentSvg: false,
        agentFallbackNote: `第 ${plan.pageIndex + 1} 页「${item.title}」自定义 SVG 未通过安全/超时/时效校验，已自动采用原生模板构图（内容完整、可正常编辑与导出）`,
      }
    }

    const built = await attemptCompile(undefined)
    const qc = qcSlidePages([built.page])
    return { page: qc.pages[0], usedAgentSvg: false }
  }

  function safeReferenceSvg(layoutRef: string, item: SlideSpec, plan: SlideVisualPlan, theme: SlideTheme, hasImg: boolean): string {
    try {
      return composeTemplateSvg({
        assetId: LAYOUT_ASSET_MAP[layoutRef] ? layoutRef : 'presentation_core:title_content',
        item,
        plan,
        theme,
        pictureAssetKeys: hasImg ? ['main'] : [],
      }).svg
    } catch {
      return composeTemplateSvg({ assetId: 'presentation_core:title_content', item, theme, pictureAssetKeys: [] }).svg
    }
  }

  /** 仅在页面需要个性视觉时尝试模型直出 SVG；数据/对比/表格页默认走确定性原生数据模板，保护可读性。 */
  function shouldTryAgentSvg(item: SlideSpec, plan: SlideVisualPlan): boolean {
    if (item.chart || item.table || item.kind === 'comparison' || item.kind === 'kpi') return false
    if (state.design?.constraints?.noExternalImages && plan.treatment === 'core') return false
    // 仅在非浏览器纯测试 mock 返回有效 SVG 时使用；失败会自动回退，因此开启不会破坏确定性。
    return Boolean(plan.whitespace === 'generous' || item.kind === 'cover' || item.kind === 'quote' || item.kind === 'section')
  }

  /** 浏览器内局部栅格化器：把复杂路径片段的受限 SVG 渲染到对应逻辑盒的 PNG（仅降级元素，不栅格化整页）。 */
  function defaultRasterizer(): ((svgFragment: string, box: { x: number; y: number; width: number; height: number }) => Promise<string | null>) | undefined {
    if (typeof document === 'undefined' || typeof Image === 'undefined') return undefined
    return (svgFragment, box) => new Promise(resolve => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(box.width * 2))
        canvas.height = Math.max(1, Math.round(box.height * 2))
        const ctx = canvas.getContext('2d')
        if (!ctx) return resolve(null)
        const img = new Image()
        const timer = setTimeout(() => resolve(null), 4_000)
        img.onload = () => {
          clearTimeout(timer)
          try {
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
            resolve(canvas.toDataURL('image/png'))
          } catch {
            resolve(null)
          }
        }
        img.onerror = () => {
          clearTimeout(timer)
          resolve(null)
        }
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgFragment)
      } catch {
        resolve(null)
      }
    })
  }

  async function pageAt(index: number, signal: AbortSignal): Promise<SlidePage> {
    const cached = prepared.get(index)
    if (cached) return cached
    const spec = state.spec
    if (!spec || !spec.pages[index]) throw new Error('找不到要生成的页面')
    state.note = '正在设计第 ' + (index + 1) + ' 页 · ' + spec.pages[index].title
    const plans = visualPlansForCurrent()
    const plan = plans[index]
    const originalItem = spec.pages[index]

    let visualSrc: { src?: string; credit?: string; note?: string } = {}
    if (originalItem.imageSrc && plan.needsImage) {
      // 样页或上一轮已解析并裁剪好的素材直接复用（同 runId 缓存与重试一致）
      visualSrc = { src: originalItem.imageSrc, credit: originalItem.imageCredit }
    } else if (plan.needsImage) {
      visualSrc = await resolveVisualSource(originalItem, plan, index, signal)
      check(signal)
      if (visualSrc.note && plan.needsImage) {
        const msg = `第 ${index + 1} 页「${originalItem.title}」：${visualSrc.note}`
        if (!state.issues.includes(msg)) state.issues.push(msg)
      }
    }

    const item = defaultBatchItem(originalItem, plan, visualSrc)
    const pageId = state.operation?.mode === 'replace'
      ? (state.operation.plannedPageIds[index] ?? state.operation.targetPageIds[index] ?? `${state.runId}-p${index}`)
      : (state.operation?.plannedPageIds[index] ?? `${state.runId}-p${index}`)

    const built = await buildAgentRefinedPage(item, plan, pageId, signal)
    check(signal)
    const page = built.page
    page.id = pageId
    page.title = item.title
    if (built.agentFallbackNote && !state.issues.includes(built.agentFallbackNote)) state.issues.push(built.agentFallbackNote)
    if (item.source && !page.notes?.includes(item.source)) {
      page.notes = [page.notes, '来源：' + item.source].filter(Boolean).join('\n')
    }
    if (visualSrc.note && !page.notes?.includes(visualSrc.note)) {
      page.notes = [page.notes, visualSrc.note].filter(Boolean).join('\n')
    }
    // 局部重设计：保留用户在原页上的额外手工文本与演讲者备注，不丢手工添加的信息。
    if (state.operation?.mode === 'replace') {
      const originalPage = state.operation.expectedPages[pageId]
      if (originalPage) {
        preserveManualAdditions(page, originalPage)
        const mergedNotes = [...new Set([
          ...(originalPage.notes ?? '').split('\n'),
          ...(page.notes ?? '').split('\n'),
        ].map(l => l.trim()).filter(Boolean))]
        page.notes = mergedNotes.join('\n')
      }
    }
    const qc = qcSlidePages([page])
    prepared.set(index, qc.pages[0])
    for (const issue of qc.issues) {
      const tagged = `第 ${index + 1} 页 · ${issue}`
      if (!state.issues.includes(tagged)) state.issues.push(tagged)
    }
    persist()
    return qc.pages[0]
  }

  function preserveManualAdditions(target: SlidePage, original: SlidePage) {
    const corpus = target.elements.map(e => e.text.replace(/[•·\s]/g, '')).join('|')
    const extras: SlideTextElement[] = []
    for (const el of original.elements) {
      const remaining = el.text.split('\n').map(l => l.trim()).filter(line => {
        const key = line.replace(/^[•·\s]+/, '').replace(/\s+/g, '')
        return key && !corpus.includes(key)
      })
      if (remaining.length) extras.push({ ...el, text: remaining.join('\n') })
    }
    let working = target
    for (const [i, extra] of extras.slice(0, 3).entries()) {
      const copy: SlideTextElement = {
        ...extra,
        id: `${target.id}-manual-keep-${i}`,
        x: 48, y: 470 - i * 34, width: 840, fontSize: Math.min(14, extra.fontSize),
      }
      working = { ...working, elements: [...working.elements, copy] }
      for (let k = 0; k < 3; k++) working = avoidOverlapForText(working, copy.id)
    }
    target.elements = working.elements
  }

  async function plan(signal: AbortSignal) {
    state.stage = 'outlining'
    state.note = '正在梳理内容…'
    const existingSpec = state.operation?.kind === 'continue' || state.operation?.kind === 'insert' ? null : state.spec
    const result = await planConversation(state.history, existingSpec, partial => {
      check(signal)
      live.value = partial
    }, signal)
    check(signal)
    if ('question' in result) {
      state.history.push('Agent 提问：' + result.question)
      say('assistant', result.question)
      state.stage = 'conversation'
      state.note = ''
    } else {
      resetBatchIds()
      state.mediaConfirmed = false
      state.spec = result.spec
      if (!result.spec.styleId) result.spec.styleId = result.spec.theme.styleId || 'consulting-decision'
      const slides = currentSlides()
      const used = state.operation && state.operation.kind !== 'create' ? slides.map(p => p.design?.layoutRef).filter((v): v is string => Boolean(v)) : []
      state.design = buildDeckDesignState(result.spec, state.media, state.design?.constraints ?? { keepManualEdits: true }, used)
      if (!state.operation) {
        state.operation = {
          kind: 'create',
          mode: 'create',
          operationId: state.runId,
          instruction: state.history.join('\n'),
          targetPageIds: [],
          expectedPages: {},
          plannedPageIds: [],
          committedPageIds: [],
          styleReused: false,
        }
      }
      state.operation.plannedPageIds = result.spec.pages.map((_, i) => `${state.runId}-p${i}`)
      state.stage = 'outline'
      state.note = '想调整哪些页？可以直接告诉我，也可以确认大纲。'
    }
  }

  /** 撤回持久化截图外发偏好：用于用户明确否定/限制外发时，保证后续无重新勾选绝不自动恢复。 */
  function revokeVisionReviewConsent(): void {
    state.media = { ...state.media, visionReview: false }
    if (state.design) {
      state.design = { ...state.design, media: { ...state.design.media, visionReview: false }, updatedAt: Date.now() }
    }
    persist()
  }

  function setMedia(next: MediaOptions) {
    if (busy.value || (state.stage !== 'preview' && state.stage !== 'imagesource')) return
    const hasSource = Boolean(next.svg || next.gallery || next.web || next.generate)
    const noImage = Boolean(next.noImage) && !hasSource
    state.media = { ...next, noImage }
    if (state.design) state.design = { ...state.design, media: { ...state.media }, updatedAt: Date.now() }
    prepared.clear()
    samples.value = []
    plansCache = null
    state.issues = []
    state.usedMedia = {}
    // imagesource 卡片勾选只暂存选项，必须点击“确认继续”或文字明确回答才确认；preview 中调整则是显式确认
    if (state.stage === 'preview') {
      state.mediaConfirmed = true
      state.note = '配图偏好已更新，可以先看样页。'
    }
    persist()
  }

  function describeImageSources(media: MediaOptions): string {
    if (media.noImage || (!media.svg && !media.gallery && !media.web && !media.generate)) return '不配图（纯文字与原生图表/留白版式）'
    const names: string[] = []
    if (media.svg) names.push('本地 SVG 插画')
    if (media.gallery) names.push('我的图库')
    if (media.web) names.push('联网配图')
    if (media.generate) names.push('AI 生图')
    return names.join('、')
  }

  /** 进入选定模板后的独立图片来源步骤：不发消息给模型、不做样页、不写画布、不调用任何图片服务。 */
  function enterImageSourceStage(): void {
    state.stage = 'imagesource'
    state.mediaConfirmed = false
    samples.value = []
    error.value = ''
    state.note = IMAGE_SOURCE_QUESTION + '（可多选，或明确选择“不配图”）'
    say('assistant', IMAGE_SOURCE_QUESTION + '\n可多选：本地 SVG 插画、我的图库、联网配图或已配置的 AI 生图；也可以明确选择“不配图”。请勾选后点击“确认继续”，或直接回复文字（例如“SVG 和联网配图”或“不配图”）。确认前我不会生成样页、修改文稿或调用图片服务。')
    persist()
  }

  async function confirmImageSourcesAction(): Promise<void> {
    if (state.stage !== 'imagesource' || !state.spec || busy.value) return
    const hasSource = Boolean(state.media.svg || state.media.gallery || state.media.web || state.media.generate)
    if (!hasSource && !state.media.noImage) {
      state.note = '请至少勾选一种图片来源，或明确勾选“不配图”，再点击确认继续。'
      persist()
      return
    }
    // 生图授权预算保护：即便勾选也只在本地确认渠道已配置时放行，否则取消生图勾选并留在本步骤
    if (state.media.generate) {
      const avail = await mediaAvailability().catch(() => ({ gallery: false, generate: false }))
      if (!avail.generate) {
        state.media = { ...state.media, generate: false }
        if (state.design) state.design = { ...state.design, media: { ...state.media }, updatedAt: Date.now() }
        state.note = 'AI 生图渠道当前未配置或未启用，未开启生图。请重新选择其他图片来源后确认继续。'
        persist()
        say('assistant', state.note)
        return
      }
    }
    if (state.media.noImage) {
      state.media = { ...state.media, svg: false, gallery: false, web: false, generate: false, noImage: true }
    }
    state.mediaConfirmed = true
    state.stage = 'preview'
    samples.value = []
    if (state.design) state.design = { ...state.design, media: { ...state.media }, updatedAt: Date.now() }
    const label = describeImageSources(state.media)
    state.note = `已确认图片来源：${label}。可先看样页或直接开始生成，也可在下方调整配图来源。`
    say('assistant', `已确认图片来源：${label}。下一步可点击“先看样页”预览，或直接点击“开始生成”。`)
    persist()
  }

  async function handleImageSourceText(text: string, sources: OfficeReference[]): Promise<boolean> {
    if (state.stage !== 'imagesource') return false
    const input = text.trim()
    say('user', text)
    if (/^(?:退出创作|取消创作|退出|算了)$/.test(input)) {
      await action('restart')
      return true
    }
    void sources
    const availability = await mediaAvailability().catch(() => ({ gallery: false, generate: false }))
    const parsed = parseImageSourceReply(input, availability, state.media.density)
    if (parsed.kind !== 'sources') {
      state.note = parsed.reason
      say('assistant', parsed.reason)
      persist()
      return true
    }
    state.media = { ...parsed.media, visionReview: state.media.visionReview }
    if (state.design) state.design = { ...state.design, media: { ...state.media }, updatedAt: Date.now() }
    state.mediaConfirmed = true
    state.stage = 'preview'
    samples.value = []
    error.value = ''
    const label = describeImageSources(state.media)
    state.note = `已确认图片来源：${label}。可先看样页或直接开始生成。`
    say('assistant', `已确认图片来源：${label}。下一步可点击“先看样页”预览，或直接点击“开始生成”。`)
    persist()
    return true
  }

  /** 计算某 localIndex 在整稿中的原子提交位置、邻接 ID 与冲突基线。 */
  function commitTargetFor(localIndex: number, page: SlidePage): { targetIndex: number; meta: CommitPageMeta } {
    const op = state.operation
    const slides = currentSlides()
    if (!op || op.mode === 'create' || op.kind === 'create') {
      // create 批次按大纲顺序逐页提交：第 localIndex 页位于整稿第 localIndex 位（第 0 页走 replace_placeholder 替换占位稿）。
      // 暂停/重开恢复时直接用 localIndex（即 progress），不依赖内存中可能未包含原稿的数组长度。
      const mode: CommitPageMeta['mode'] = localIndex === 0 && state.progress === 0 ? 'create' : 'append'
      const targetIndex = localIndex
      return {
        targetIndex,
        meta: {
          mode,
          operationId: `${op?.operationId ?? state.runId}:p${localIndex}`,
          targetIndex,
          beforeId: targetIndex > 0 ? `${op?.operationId ?? state.runId}-p${localIndex - 1}` : null,
          afterId: null,
          design: state.design ?? undefined,
        },
      }
    }

    if (op.mode === 'replace') {
      const targetId = op.targetPageIds[localIndex] ?? page.id
      const foundIdx = slides.findIndex(s => s.id === targetId)
      if (foundIdx < 0) throw new Error(`目标页（稳定 ID ${targetId}）已被删除，已停止覆盖以保护文稿`)
      const expectedOriginal = op.expectedPages[targetId] ?? slides[foundIdx]
      return {
        targetIndex: foundIdx,
        meta: {
          mode: 'replace',
          operationId: `${op.operationId}:r${localIndex}`,
          targetIndex: foundIdx,
          beforeId: foundIdx > 0 ? slides[foundIdx - 1]?.id ?? null : null,
          afterId: foundIdx + 1 < slides.length ? slides[foundIdx + 1]?.id ?? null : null,
          expectedPage: expectedOriginal,
          design: state.design ?? undefined,
        },
      }
    }

    // append / insert：按稳定锚点 afterPageId 解析位置，并跳过本次运行已插入的连续页面。
    const runIds = new Set(op.committedPageIds)
    let basePos = 0
    if (op.afterPageId !== undefined && op.afterPageId !== null) {
      const anchorIdx = slides.findIndex(s => s.id === op.afterPageId)
      if (anchorIdx < 0) throw new Error('插入锚点页已被删除或移动，已保留手工编辑，请重新确认插入位置')
      basePos = anchorIdx + 1
    } else if (op.afterPageId === null) {
      basePos = 0
    } else if (typeof op.insertIndex === 'number') {
      basePos = Math.max(0, Math.min(slides.length, op.insertIndex))
    } else {
      basePos = slides.length // 续写默认追加在文末
    }
    let pos = Math.min(basePos, slides.length)
    while (pos < slides.length && runIds.has(slides[pos].id)) pos += 1
    const mode: CommitPageMeta['mode'] = op.mode === 'insert' ? 'insert' : 'append'
    return {
      targetIndex: pos,
      meta: {
        mode,
        operationId: `${op.operationId}:p${localIndex}`,
        targetIndex: pos,
        beforeId: pos > 0 ? slides[pos - 1]?.id ?? null : null,
        afterId: pos < slides.length ? slides[pos]?.id ?? null : null,
        design: state.design ?? undefined,
      },
    }
  }

  async function runReviewOnly(targetIds?: string[], visionOverride?: boolean, signal?: AbortSignal) {
    if (!commit || !hydrated.value || disposed) return
    const slides = currentSlides()
    if (!slides.length) return
    reviewing.value = true
    const prevStage = state.stage
    const prevNote = state.note
    state.stage = 'review'
    state.note = '正在生成单页与缩略图并做视觉审查…'
    persist()
    try {
      const runner = hooks.runReviewFn ?? runVisualReview
      // 独立审查绝不回退读取持久 media.visionReview：只有本次调用显式传入 true（当次肯定指令/一次性按钮）才允许外发。
      const visionWanted = visionOverride === true
      const theme = state.design?.style.theme ?? state.spec?.theme ?? itemTheme()
      const result = await runner(slides, {
        visionReview: visionWanted,
        theme,
        spec: state.spec,
        design: state.design ?? undefined,
        media: state.media,
        signal,
        commitRepaired: async updates => {
          const accepted: number[] = []
          for (const u of updates) {
            if (signal?.aborted) break
            // 只处理目标页且原页未被并发修改；仅接受本次运行生成页或用户显式审查页
            if (targetIds && !targetIds.includes(u.expectedPage.id)) continue
            const liveSlides = currentSlides()
            const curIdx = liveSlides.findIndex(p => p.id === u.expectedPage.id)
            if (curIdx < 0 || JSON.stringify(liveSlides[curIdx]) !== JSON.stringify(u.expectedPage)) continue
            const meta: CommitPageMeta = {
              mode: 'replace',
              operationId: `review-${u.expectedPage.id}-${state.runId}`,
              targetIndex: curIdx,
              expectedPage: u.expectedPage,
              beforeId: curIdx > 0 ? liveSlides[curIdx - 1]?.id ?? null : null,
              afterId: curIdx + 1 < liveSlides.length ? liveSlides[curIdx + 1]?.id ?? null : null,
            }
            try {
              await commit(u.page, curIdx, state.runId, u.expectedPage, theme, meta)
              applyInternalCommit(u.page, curIdx, 'replace', u.expectedPage.id)
              accepted.push(u.pageNumber)
            } catch {
              // 冲突页跳过，保留手工修改
            }
          }
          return accepted
        },
      })
      state.reviewReport = result.report
      lastReview.value = result.report
      const lines = [
        result.report.visualModelUsed ? result.report.visualModelNote : RULE_ONLY_NOTE,
        result.report.repairedPages.length ? `已仅对目标页（${result.report.repairedPages.map(n => `第 ${n} 页`).join('、')}）完成修复并复查。` : '未发现需要自动修复的目标页，或目标页已有手工修改而保留原样。',
      ]
      if (result.report.unresolvedPages.length) {
        lines.push(`复查后仍需关注页码：${result.report.unresolvedPages.map(n => `第 ${n} 页`).join('、')}`)
      }
      state.note = lines.join('\n')
      say('assistant', state.note)
      state.stage = prevStage === 'review' ? 'done' : prevStage
      persist()
    } catch (cause) {
      state.stage = prevStage
      state.note = prevNote
      if (!signal?.aborted) throw cause
    } finally {
      reviewing.value = false
    }
  }

  async function generate(signal: AbortSignal) {
    if (!commit || !state.spec) return
    // 重设计开始时刷新未提交目标页的原文基线（包含用户在确认大纲前的手工修改；生成中途再改才触发冲突保护）。
    if (state.operation?.mode === 'replace') {
      const liveSlides = currentSlides()
      for (const targetId of state.operation.targetPageIds) {
        if (state.operation.committedPageIds.includes(targetId)) continue
        const cur = liveSlides.find(p => p.id === targetId)
        if (cur) state.operation.expectedPages[targetId] = JSON.parse(JSON.stringify(cur)) as SlidePage
      }
    }
    state.stage = 'generating'
    persist()

    while (state.progress < state.spec.pages.length) {
      const index = state.progress
      const page = await pageAt(index, signal)
      check(signal)
      const target = commitTargetFor(index, page)
      const expectedArg = target.meta.mode === 'replace' ? target.meta.expectedPage : undefined
      await commit(page, target.targetIndex, state.runId, expectedArg, state.spec.theme, target.meta)
      applyInternalCommit(page, target.targetIndex, target.meta.mode, page.id)
      if (state.operation && !state.operation.committedPageIds.includes(page.id)) {
        state.operation.committedPageIds.push(page.id)
      }
      state.progress += 1
      persist()
      check(signal)
      await new Promise(resolve => setTimeout(resolve, 60))
      check(signal)
    }

    state.stage = 'review'
    state.note = '正在审查单页与全套缩略图…'
    persist()
    const theme = state.spec.theme
    const slidesAfter = currentSlides()
    const batchIds = state.operation?.committedPageIds.slice() ?? slidesAfter.map(p => p.id)
    const runner = hooks.runReviewFn ?? runVisualReview
    const visionWanted = Boolean(state.media.visionReview)

    // 自动成稿审查只自动修复本批生成页，绝不触碰原稿或非本批手工页。
    const result = await runner(slidesAfter, {
      visionReview: visionWanted,
      theme,
      spec: state.spec,
      design: state.design ?? undefined,
      media: state.media,
      signal,
      commitRepaired: async updates => {
        const accepted: number[] = []
        for (const u of updates) {
          if (!batchIds.includes(u.expectedPage.id) || signal?.aborted) continue
          const liveSlides = currentSlides()
          const curIdx = liveSlides.findIndex(p => p.id === u.expectedPage.id)
          if (curIdx < 0 || JSON.stringify(liveSlides[curIdx]) !== JSON.stringify(u.expectedPage)) continue
          const meta: CommitPageMeta = {
            mode: 'replace',
            operationId: `auto-review-${u.expectedPage.id}-${state.runId}`,
            targetIndex: curIdx,
            expectedPage: u.expectedPage,
            beforeId: curIdx > 0 ? liveSlides[curIdx - 1]?.id ?? null : null,
            afterId: curIdx + 1 < liveSlides.length ? liveSlides[curIdx + 1]?.id ?? null : null,
          }
          try {
            await commit(u.page, curIdx, state.runId, u.expectedPage, theme, meta)
            applyInternalCommit(u.page, curIdx, 'replace', u.expectedPage.id)
            accepted.push(u.pageNumber)
          } catch {
            // 单页冲突不阻断其余目标页复查
          }
        }
        return accepted
      },
    })

    state.reviewReport = result.report
    lastReview.value = result.report
    if (state.design) {
      state.design = mergeUsedCompositions(state.design, result.pages)
      hooks.updateDesign?.(state.design)
    }

    const kindLabel = state.operation?.kind === 'continue' ? '续写'
      : state.operation?.kind === 'insert' ? '插页'
      : state.operation?.kind === 'redesign' ? '局部重设计' : '新建'
    const summaryHead = state.operation?.mode === 'replace'
      ? `已完成重设计 ${state.progress} 页，未触碰其他页面。`
      : kindLabel === '新建'
        ? `已完成 ${state.progress} 页。`
        : `已${kindLabel}并新增 ${state.progress} 页（原有页面与手工修改保持不变）。`
    const lines = [
      summaryHead,
      result.report.visualModelUsed ? result.report.visualModelNote : RULE_ONLY_NOTE,
    ]
    if (result.report.repairedPages.length) {
      lines.push(`已针对问题页（${result.report.repairedPages.map(n => `第 ${n} 页`).join('、')}）自动修复并复查。`)
    }
    if (result.report.unresolvedPages.length) {
      lines.push(`复查后仍建议关注：${result.report.unresolvedPages.map(n => `第 ${n} 页`).join('、')}`)
    }
    const extraIssues = [...new Set(state.issues)].slice(0, 6)
    if (extraIssues.length) lines.push(...extraIssues.map(s => '· ' + s))

    state.note = lines.join('\n')
    state.stage = 'done'
    samples.value = []
    prepared.clear()
    say('assistant', state.note)

    const opId = state.operation?.operationId
    if (opId) {
      try {
        await completeSlideDesigns(resourceId, [opId])
      } catch {
        // 非桌面或无 MCP 请求时为 no-op
      }
    }
    persist()
  }

  async function action(name: string, theme?: SlideTheme): Promise<void> {
    if (!commit || disposed) return
    if (restoring.value) await ready
    if (disposed || !hydrated.value) return
    if (name === 'pause') {
      state.note = '正在暂停，等待当前操作结束…'
      pending?.abort()
      return
    }
    if (running.value || reviewing.value) return
    if (name === 'retry' && failedStart) {
      const retryArgs = failedStart
      failedStart = null
      await startOperation(retryArgs.kind, retryArgs.instruction, retryArgs.init)
      return
    }
    if (name === 'retry') {
      // 生成/恢复中途失败会停在 paused；此时“重试”等价于从断点继续（幂等提交去重），不能重走 generate 起始门禁。
      if (state.stage === 'paused' && (lastAction === 'generate' || lastAction === 'resume')) name = 'resume'
      else name = lastAction || 'plan'
    }
    const spec = state.spec
    const stage = state.stage

    // 独立图片来源步骤不可绕过：未确认来源前 preview/generate 一律拒绝进入样页或生成流程
    if (name === 'confirm-imagesource') {
      await confirmImageSourcesAction()
      return
    }
    if (name === 'preview' || name === 'generate') {
      if (name === 'generate' && stage === 'template') {
        state.note = '请先选择模板；选定模板后还需单独确认图片来源，之后才能开始生成。'
        persist()
        return
      }
      if (stage === 'imagesource' && !state.mediaConfirmed) {
        state.note = IMAGE_SOURCE_QUESTION + '（请先点击“确认继续”或回复具体来源，确认前不能生成样页或开始生成）'
        persist()
        return
      }
      if (name === 'preview') {
        if (stage !== 'preview' || !state.mediaConfirmed) {
          if (stage === 'preview') enterImageSourceStage()
          persist()
          return
        }
      }
      if (name === 'generate' && (stage === 'preview') && !state.mediaConfirmed) {
        enterImageSourceStage()
        return
      }
    }

    if (name === 'review' || name === 'vision-review') {
      // “视觉模型复核”是一次性按钮授权：仅本次运行传 true，绝不改写持久 media.visionReview；
      // “重新规则审查”始终只做本地规则检查（即使旧 media.visionReview 为 true 也不外发，也不改写偏好）。
      await runReviewOnly(undefined, name === 'vision-review')
      return
    }
    if (name === 'restart') {
      pending?.abort()
      failedStart = null
      const oldOpId = state.operation?.operationId
      resetBatchIds()
      const keepHandled = [...state.handledRequestIds]
      Object.assign(state, fresh())
      state.handledRequestIds = keepHandled
      error.value = ''
      internalSlides = []
      lastReview.value = null
      persist()
      if (oldOpId) void completeSlideDesigns(resourceId, [oldOpId]).catch(() => undefined)
      return
    }
    if (name === 'back' && spec && ['preview', 'imagesource', 'template', 'paused'].includes(stage)) {
      failedStart = null
      if (stage === 'preview' || stage === 'imagesource') state.stage = 'template'
      else if (stage === 'paused') state.stage = 'outline'
      else state.stage = 'outline'
      state.note = ''
      resetBatchIds()
      error.value = ''
      persist()
      return
    }
    if (name === 'confirm' && stage === 'outline' && spec) {
      // 续写/插页/重设计：已明确选择过图片来源的可沿用确认风格直接进预览；缺失选择的先问图片来源。
      if (state.operation && state.operation.kind !== 'create') {
        if (!state.mediaConfirmed) {
          enterImageSourceStage()
          return
        }
        state.stage = 'preview'
        state.operation.styleReused = true
        state.note = `复用已确认风格「${spec.theme.name}」与素材偏好。可先看样页或直接生成，也可点“更换模板”调整风格。`
      } else {
        state.stage = 'template'
        state.batch = 0
        state.note = '根据大纲选择模板，或描述你想要的风格。'
        say('assistant', '已确认 ' + spec.pages.length + ' 页大纲。')
      }
      persist()
      return
    }
    if (name === 'choose' && theme && spec && (stage === 'template' || stage === 'preview')) {
      resetBatchIds()
      state.mediaConfirmed = false
      spec.theme = theme
      spec.styleId = theme.styleId ?? spec.styleId
      state.design = buildDeckDesignState(spec, state.media, state.design?.constraints ?? { keepManualEdits: true }, state.design?.usedCompositions ?? [])
      state.design.style.theme = { ...theme }
      hooks.updateDesign?.(state.design)
      invalidatePlans()
      samples.value = []
      error.value = ''
      // 选定模板后进入独立图片来源步骤（点击与文字选模板共用此分支），确认前不做样页、不写画布、不调用图片服务
      enterImageSourceStage()
      return
    }
    if (name === 'plan' && !['conversation', 'outline'].includes(stage)) return
    if (name === 'preview' && stage !== 'preview') return
    if (name === 'generate' && stage !== 'preview' && stage !== 'done') return
    if (name === 'resume' && stage !== 'paused') return
    if (!['plan', 'preview', 'generate', 'resume'].includes(name)) return

    lastAction = name
    pending = new AbortController()
    const signal = pending.signal
    running.value = true
    error.value = ''
    try {
      if (name === 'plan') await plan(signal)
      else if (name === 'preview' && spec) {
        invalidateSamplesOnly()
        const plans = visualPlansForCurrent()
        const imageIdx = plans.findIndex(p => p.needsImage)
        const dataIdx = spec.pages.findIndex(p => ['chart', 'table', 'comparison', 'kpi'].includes(p.kind))
        const indices = [0, imageIdx, dataIdx, 1, 2].filter(i => i >= 0)
        for (const i of new Set(indices)) {
          if (i >= spec.pages.length || samples.value.length >= 3) continue
          samples.value.push(await pageAt(i, signal))
        }
        state.note = '样页已就绪。可调整风格/配图来源或直接开始生成。'
      } else if (name === 'resume') {
        // 若暂停发生在审查前，先补齐未生成页；若页已全部提交则直接进入审查与收尾（幂等提交会自动去重）。
        await generate(signal)
      } else {
        await generate(signal)
      }
      void drainPendingDesigns()
    } catch (cause) {
      if (state.stage === 'generating' || state.stage === 'review') {
        state.stage = 'paused'
        lastAction = 'resume'
      } else {
        state.stage = stage === 'review' || stage === 'generating' ? 'paused' : stage
      }
      state.note = signal.aborted ? '已暂停，可点击继续生成或重试。' : ''
      if (!signal.aborted) {
        const rawMsg = cause instanceof Error ? cause.message : String(cause)
        error.value = sanitizePublicSlideText(rawMsg) || '操作未完成，请核对后重试'
        say('assistant', `本步未完成（已保留现有页面与手工修改）：${error.value}`)
      }
    } finally {
      live.value = null
      running.value = false
      pending = undefined
      persist()
    }
  }

  function invalidateSamplesOnly() {
    // 样页不主动清掉 prepared 中已解析的素材？pageAt 内部使用 prepared 缓存，为保持样页与成稿完全一致不清 prepared；
    // 切换媒体/模板时已通过 invalidatePlans 清过缓存，这里只清展示数组。
    samples.value = []
  }

  function describeInsertTarget(decision: SlideIntentDecision, slides: SlidePage[], text: string): { afterPageId?: string | null; insertIndex?: number } {
    if (decision.afterPageNumber !== undefined) {
      const n = decision.afterPageNumber
      if (n <= 0 || n > slides.length) throw new Error(`找不到第 ${n} 页，请核对页码后再插入`)
      return { afterPageId: slides[n - 1]?.id ?? null, insertIndex: n }
    }
    if (decision.beforePageNumber !== undefined) {
      const n = decision.beforePageNumber
      if (n < 1 || n > slides.length) throw new Error(`找不到第 ${n} 页，请核对页码后再插入`)
      return { afterPageId: n === 1 ? null : slides[n - 2]?.id ?? null, insertIndex: n - 1 }
    }
    const activeId = hooks.getActiveSlideId?.()
    const activeIdx = activeId ? slides.findIndex(p => p.id === activeId) : -1
    if (activeIdx >= 0 && text.includes('当前页')) return { afterPageId: slides[activeIdx].id }
    return { afterPageId: undefined } // 默认插在文末/追加
  }

  /** 统一创作入口：接受用户对话、功能区或 MCP 委派请求。 */
  async function startOperation(
    kind: 'continue' | 'insert' | 'redesign',
    instruction: string,
    init: {
      decision?: SlideIntentDecision
      targetPageIds?: string[]
      afterPageId?: string | null
      insertIndex?: number
      count?: number
      operationId?: string
      requestId?: string
      sources?: OfficeReference[]
      explicitBlank?: boolean
    },
  ): Promise<void> {
    if (!hydrated.value || disposed) return
    const slides = currentSlides()
    if (!slides.length) throw new Error('当前演示文稿还没有页面')

    if (kind === 'insert' && init.explicitBlank) {
      // 显式空白页：直接插入主题色空白页并写入撤销栈，不调用大纲模型。
      let afterId = init.afterPageId
      let pos: number
      if (afterId === null) {
        pos = 0
      } else if (typeof afterId === 'string') {
        const anchorIdx = slides.findIndex(p => p.id === afterId)
        if (anchorIdx < 0) throw new Error('插入锚点页已被删除或移动，未插入空白页')
        pos = anchorIdx + 1
      } else if (typeof init.insertIndex === 'number') {
        pos = Math.max(0, Math.min(slides.length, init.insertIndex))
        afterId = pos > 0 ? slides[pos - 1]?.id ?? null : null
      } else {
        // 未指定位置时默认追加到文末（与续写/普通插页的默认行为一致）。
        pos = slides.length
        afterId = slides.length ? slides[slides.length - 1].id : null
      }
      const theme = state.design?.style.theme ?? state.spec?.theme ?? itemTheme()
      const blank: SlidePage = { id: `${newOperationId()}-blank`, title: '新幻灯片', elements: [], background: theme.background, notes: '' }
      const meta: CommitPageMeta = {
        mode: 'insert',
        operationId: `${blank.id}-op`,
        targetIndex: pos,
        beforeId: pos > 0 ? slides[pos - 1]?.id ?? null : null,
        afterId: pos < slides.length ? slides[pos]?.id ?? null : null,
      }
      if (commit) {
        await commit(blank, pos, state.runId, undefined, theme, meta)
        applyInternalCommit(blank, pos, 'insert', blank.id)
      }
      say('assistant', '已按你的明确要求插入一页空白幻灯片（可在面板点击撤销）。')
      failedStart = null
      persist()
      return
    }

    const previousDesign = state.design
    const design = ensureDesignForExisting(state.spec?.theme ?? previousDesign?.style.theme)
    const theme = design.style.theme
    const constraints = parseVisualConstraints(instruction, { ...design.constraints, keepManualEdits: true })
    design.constraints = constraints
    if (/不要联网|禁止联网|无外部图片/.test(instruction)) state.media = { ...state.media, web: false }
    else if (/联网配图|开启联网/.test(instruction) && !/不要|禁止|取消/.test(instruction)) state.media = { ...state.media, web: true }
    // 付费生图预算保护：不随非付费来源跨批次静默继承（续写新页会产生新的付费任务）；仅本批明确指令或本批独立确认开启
    if (state.media.generate) {
      state.media = { ...state.media, generate: false }
      state.mediaConfirmed = false
    }
    if (/AI 生图|使用生图|付费生图/.test(instruction) && !/不要|禁止|关闭/.test(instruction)) {
      // 本批指令显式要求 AI 生图（仍需图片工作室渠道配置与预算去重保护）
      state.media = { ...state.media, generate: true }
      state.mediaConfirmed = true
    }
    // 新一轮创作不继承上一轮的截图外发勾选；仅本批 preview 中重新显式勾选才在 generate 复核时发送。
    state.media = { ...state.media, visionReview: false }
    design.media = { ...state.media }
    design.constraints = constraints
    state.design = design
    hooks.updateDesign?.(design)

    const operationId = (init.operationId && /^[a-zA-Z0-9_-]{4,120}$/.test(init.operationId))
      ? init.operationId
      : fullUuidFallback('op')
    const reference = init.sources ? await officeReferencePrompt(init.sources) : ''
    const fullInstruction = [instruction, reference].filter(Boolean).join('\n')

    state.operation = {
      kind,
      mode: kind === 'redesign' ? 'replace' : kind === 'continue' ? 'append' : 'insert',
      operationId,
      instruction: fullInstruction,
      targetPageIds: [],
      expectedPages: {},
      plannedPageIds: [],
      committedPageIds: [],
      styleReused: true,
      ...(init.requestId ? { requestId: init.requestId } : {}),
    }
    state.runId = operationId
    state.progress = 0
    state.issues = []
    state.usedMedia = {}
    prepared.clear()
    samples.value = []
    plansCache = null
    state.reviewReport = null
    lastReview.value = null
    error.value = ''

    // 保留确认过的主题与素材偏好；历史缺失设计时上面已从画布推断。
    const baseTheme: SlideTheme = theme
    const baseSpecContext: DeckSpec = {
      topic: state.spec?.topic || slides[0]?.title || '演示文稿',
      projectType: state.spec?.projectType || '',
      audience: state.spec?.audience || '',
      focus: state.spec?.focus || [],
      theme: baseTheme,
      styleId: design.style.styleId,
      pages: slides.map(p => slideSpecFromCanvasPage(p)),
    }

    pending = new AbortController()
    const signal = pending.signal
    running.value = true
    try {
      state.stage = 'outlining'
      state.note = kind === 'continue' ? '正在读取已有文稿与设计，规划新增大纲…'
        : kind === 'insert' ? '正在规划插入页的大纲…' : '正在分析目标页内容，准备局部重设计…'
      persist()

      if (kind === 'continue' || kind === 'insert') {
        const placement = init.afterPageId !== undefined || init.insertIndex !== undefined
          ? { afterPageId: init.afterPageId, insertIndex: init.insertIndex }
          : describeInsertTarget(init.decision ?? { kind, reason: '' }, slides, instruction)
        if (placement.afterPageId !== undefined) state.operation.afterPageId = placement.afterPageId
        if (placement.insertIndex !== undefined) state.operation.insertIndex = placement.insertIndex
        const count = Math.min(20, Math.max(1, init.count ?? 3))
        const newSpec = await planAdditionalPages(fullInstruction, baseSpecContext, slides, kind, count, signal)
        check(signal)
        const newPages = newSpec.pages
        newSpec.theme = { ...baseTheme }
        newSpec.styleId = design.style.styleId
        state.spec = { ...newSpec, theme: baseTheme, styleId: design.style.styleId }
        state.operation.plannedPageIds = newPages.map((_, i) => `${operationId}-p${i}`)
        state.stage = 'outline'
        const placementLabel = kind === 'insert'
          ? (state.operation.afterPageId === null ? '文稿开头' : state.operation.afterPageId ? `第 ${slides.findIndex(p => p.id === state.operation!.afterPageId) + 1} 页之后` : '文稿末尾')
          : '文稿末尾'
        state.note = `${kind === 'continue' ? '续写' : '插页'}大纲已生成 ${newPages.length} 页（插入位置：${placementLabel}）。将复用已确认风格「${baseTheme.name}」与素材偏好。`
        say('assistant', `已读取现有 ${slides.length} 页与设计「${baseTheme.name}」，为你准备了${kind === 'continue' ? '续写' : '插页'}新增大纲（${newPages.length} 页）：\n${newPages.map((p, i) => `${i + 1}. ${p.title}`).join('\n')}\n确认大纲后生成，不会改动已有页面。`)
      } else {
        const targetIds = init.targetPageIds?.length
          ? init.targetPageIds
          : slides.map(p => p.id)
        const targets = targetIds.map(id => {
          const idx = slides.findIndex(p => p.id === id)
          if (idx < 0) throw new Error('找不到指定重设计的目标页')
          return { page: slides[idx], index: idx }
        })
        state.operation.targetPageIds = targets.map(t => t.page.id)
        state.operation.plannedPageIds = targets.map(t => t.page.id)
        for (const t of targets) state.operation.expectedPages[t.page.id] = JSON.parse(JSON.stringify(t.page)) as SlidePage
        // 显式重设计仅依据内容与版式重排，设计规范保持文稿已确认风格
        const redSpec = await planRedesignPages(fullInstruction, targets, baseSpecContext, signal)
        check(signal)
        state.spec = {
          ...baseSpecContext,
          theme: baseTheme,
          styleId: design.style.styleId,
          pages: redSpec.pages.slice(0, targets.length).map((p, i) => ({ ...p, pageId: redSpec.pages[i]?.pageId || createId('outline') })),
        }
        state.stage = 'outline'
        const pageLabel = targets.map(t => `第 ${t.index + 1} 页`).join('、')
        state.note = `已整理 ${pageLabel} 的重设计大纲，将保留原有观点、数据与手工文本，仅重排版式。确认后即可生成。`
        say('assistant', `将为 ${pageLabel} 做局部重设计（共 ${targets.length} 页），其余页面保持不变。`)
      }
      failedStart = null
      persist()
    } catch (cause) {
      state.stage = state.spec ? 'done' : 'conversation'
      failedStart = { kind, instruction, init }
      if (!signal.aborted) {
        const rawMsg = cause instanceof Error ? cause.message : String(cause)
        error.value = sanitizePublicSlideText(rawMsg) || '大纲生成未完成，请重试'
        say('assistant', `新增大纲未生成（原文稿未改动）：${error.value}。你可以直接说“重试”再试一次。`)
      }
      persist()
    } finally {
      running.value = false
      pending = undefined
    }
  }

  async function submit(text: string, sources: OfficeReference[], hasContent: boolean, context?: Partial<SlideOperationContext>): Promise<boolean> {
    if (!commit || disposed) return false
    if (restoring.value) await ready
    if (disposed || !hydrated.value || busy.value) return false
    // 独立图片来源步骤中所有文字回复都由本步骤接管，绝不落入单图卡片、普通 ACP 或直接生成
    if (state.stage === 'imagesource') {
      return handleImageSourceText(text, sources)
    }
    const slides = currentSlides()
    const activeId = hooks.getActiveSlideId?.()
    const activeIdx = activeId ? Math.max(0, slides.findIndex(p => p.id === activeId)) : 0
    const decision = routeSlideIntent(text, {
      hasContent,
      stage: state.stage,
      slideCount: slides.length,
      activeSlideIndex: activeIdx,
    })

    // 任何含明确否定视觉外发/限定仅本地检查的输入（即使混在其他指令里）都先撤回持久截图授权。
    if (decision.revokeVisionConsent || isVisionDenyInstruction(text)) {
      revokeVisionReviewConsent()
    }

    // 单图增删改走既有图片确认卡片（此处不推用户气泡，避免重复消息）
    if (decision.kind === 'image') return false

    if (decision.kind === 'direct') {
      // 进行中的创作阶段文字交流（如“不要联网配图”“你推荐哪个”）仍由创作状态机处理；
      // 精确文字修改（精简当前页/把X改成Y/标题改为）即使创作中也放行给普通编辑。
      if (active.value && state.stage !== 'done' && !TEXT_DIRECT_EXCEPTIONS.test(text)) {
        return handleActiveStageText(text, sources)
      }
      return false
    }

    // 进行中的创作流程：create 类指令按阶段语义处理（确认大纲/选模板/改大纲/继续问答等）
    if (decision.kind === 'create' && active.value && state.stage !== 'done') {
      return handleActiveStageText(text, sources)
    }

    const reference = await officeReferencePrompt(sources)
    if (disposed) return true

    if (decision.kind === 'create') {
      say('user', text)
      await action('restart')
      state.operation = null
      state.history.push([text, reference].filter(Boolean).join('\n'))
      persist()
      await action('plan')
      return true
    }

    if (decision.kind === 'review') {
      say('user', text)
      state.history.push(text)
      persist()
      // 明确肯定指令只授权本轮审查（不改写持久 media.visionReview）；否定/疑问/引用/普通本地审查显式传 false。
      await runReviewOnly(undefined, decision.visionReview === true)
      return true
    }

    say('user', text)
    try {
      if (decision.kind === 'insert') {
        const placement = describeInsertTarget(decision, slides, text)
        await startOperation('insert', text, {
          decision,
          afterPageId: placement.afterPageId,
          insertIndex: placement.insertIndex,
          count: decision.count ?? 1,
          explicitBlank: decision.explicitBlank,
          operationId: context?.operationId,
        })
      } else if (decision.kind === 'continue') {
        await startOperation('continue', text, {
          decision,
          count: decision.count ?? 3,
          operationId: context?.operationId,
        })
      } else if (decision.kind === 'redesign') {
        const targetIds = decision.targetPageNumbers?.map(n => slides[n - 1]?.id).filter((id): id is string => Boolean(id))
        await startOperation('redesign', text, {
          decision,
          targetPageIds: targetIds,
          operationId: context?.operationId,
        })
      }
      return true
    } catch (cause) {
      const rawMsg = cause instanceof Error ? cause.message : String(cause)
      error.value = sanitizePublicSlideText(rawMsg) || '操作未完成，请核对后重试'
      say('assistant', error.value)
      persist()
      return true
    }
  }

  const TEXT_DIRECT_EXCEPTIONS = /精简当前页|精简文案|把.{1,20}改[成为]|将.{1,20}改[成为]|标题改/

  /** 处于活跃创作阶段（对话/大纲/模板/样页/暂停）时的对话指令处理（沿用基线行为并扩展中文序号选择）。 */
  async function handleActiveStageText(text: string, sources: OfficeReference[]): Promise<boolean> {
    if (!commit || busy.value) return false
    if (state.stage === 'imagesource') return handleImageSourceText(text, sources)
    const reference = await officeReferencePrompt(sources)
    if (disposed) return true
    const input = text.trim().replace(/[。！!]+$/, '')
    const previousWeb = state.media.web
    if (/^(?:请|允许|开启|使用)?(?:联网配图|搜索图片|自动配图)$/.test(input)) {
      state.media.web = true
    } else if (/(?:不要|禁止|取消|关闭|不用|无需).*(?:联网|配图|图片)/.test(input)) {
      state.media.web = false
    }
    say('user', text)
    const stage = state.stage
    if (stage === 'template' && /^(?:返回|修改|调整|重看|查看)大纲$/.test(input)) {
      await action('back')
    } else if (stage === 'preview' && /^(?:换|更换|重选|返回)模板$/.test(input)) {
      await action('back')
    } else if (/^(?:请|允许|开启|使用|取消|不要|关闭)?(?:联网配图|搜索图片|自动配图)$/.test(input)) {
      if (stage === 'preview' && previousWeb !== state.media.web) setMedia(state.media)
      say('assistant', state.media.web ? '已允许按页面内容联网检索配图。' : '已关闭联网配图。')
      persist()
    } else if (stage === 'outline' && /^(确认(大纲)?|大纲确认|没问题|可以|继续|下一步|好的?|ok)$/i.test(input)) {
      await action('confirm')
    } else if (stage === 'paused' && /^(继续(生成)?|恢复|重试)$/.test(input)) {
      await action('resume')
    } else if (stage === 'preview' && /^(开始|直接|确认|继续)?(生成|制作)(整份|全部|PPT|演示)?$|^(开始|确认|继续|可以)$/i.test(input)) {
      await action('generate')
    } else if (stage === 'preview' && /样页|预览/.test(input) && !/修改|调整/.test(input)) {
      await action('preview')
    } else if (stage === 'template' && /^(?:请)?(?:用默认模板)?(?:直接|默认)?(?:开始|直接)?(?:生成|制作)(?:整份|全部|PPT|演示|吧)?$/i.test(input)) {
      // 模板阶段文字“直接生成”：先代选推荐模板但仍进入图片来源确认，绝不绕过来源询问直接生成
      const fallbackTheme = templateChoices(state.spec!, state.batch)[0]
      say('assistant', `已先为你选用模板「${fallbackTheme.name}」，接下来请确认图片来源。`)
      await action('choose', fallbackTheme)
    } else if ((stage === 'template' || stage === 'preview') && !/大纲|章节|合并|拆分|删.*页|增加.*页|提前|移到|放到|标题改为|补充|改写|重排/.test(input)) {
      const ordinal = input.match(/^(?:选|选择|用|使用)?第?([一二三四1234])(?:个|款|套|张)?(?:模板)?$/)?.[1]
      if (/推荐哪个|怎么选|有什么区别|[？?]$/.test(input)) {
        const choice = templateChoices(state.spec!, 0)[0]
        say('assistant', '建议选「' + choice.name + '」，配色与版式风格统一。如果合适，请点击模板或回复模板名称。')
        persist()
      } else if (/换一批|更多模板/.test(input)) {
        state.stage = 'template'
        state.batch = (state.batch + 1) % batchCount
        persist()
      } else if (ordinal) {
        const index = Number(ordinal) || '一二三四'.indexOf(ordinal) + 1
        const theme = templateChoices(state.spec!, state.batch)[index - 1]
        if (theme) await action('choose', theme)
        else say('assistant', '这一批没有这个序号，请选择卡片中显示的模板。')
      } else {
        const chosen = customTheme(state.spec!.theme, input)
        if (chosen === state.spec!.theme && !input.includes(chosen.name) && chosen.styleId === state.spec!.styleId) {
          say('assistant', '请告诉我模板名称、序号或具体配色，也可以说“修改大纲”。')
          persist()
        } else {
          await action('choose', chosen)
        }
      }
    } else {
      if (stage === 'paused' || stage === 'template' || stage === 'preview') state.stage = 'outline'
      state.history.push([text, reference].filter(Boolean).join('\n'))
      persist()
      await action('plan')
    }
    return true
  }

  /** 处理来自 MCP（非空白 add_slide）委派的新增页请求：展示大纲等用户确认，绝不直接写空白页。 */
  async function handleDesignRequest(req: SlideDesignRequestPayload): Promise<void> {
    if (!commit || disposed || !hydrated.value) return
    if (req.deckId !== resourceId) return
    if (state.handledRequestIds.includes(req.requestId)) return
    if (busy.value) return // 正在生成时保留在 Rust pending 队列，完成后再 drain

    const slides = currentSlides()
    const kind: 'continue' | 'insert' = req.kind === 'insert' || req.afterPageId != null || typeof req.index === 'number' ? 'insert' : 'continue'
    const instruction = req.instruction?.trim() || req.title || '新增一页演示内容'
    const countMatch = instruction.match(/(\d+|[一二三四五六七八九十两]+)\s*页/)
    const defaultCount = countMatch ? Math.max(1, Math.min(20, Number(countMatch[1]) || 1)) : 1

    // 先记录 requestId 并落盘，再 ack Rust，保证重开窗口不会重复执行同一委派请求
    state.handledRequestIds = [...state.handledRequestIds, req.requestId].slice(-40)
    persist()
    try {
      await ackSlideDesigns(resourceId, [req.requestId])
    } catch {
      // 浏览器 mock 环境不支持时忽略
    }

    say('assistant', `收到 Agent 的新增页请求：「${req.title || '新增页'}」。已接入统一创作流程，正在整理新增大纲（沿用文稿已确认风格，确认后再写入）。`)
    const afterId = req.afterPageId !== undefined && req.afterPageId !== null
      ? req.afterPageId
      : typeof req.index === 'number' && req.index > 0
        ? slides[Math.min(req.index - 1, slides.length - 1)]?.id ?? null
        : req.afterPageId === null && typeof req.index === 'number' && req.index === 0
          ? null
          : undefined
    const insertIndex = typeof req.index === 'number' ? req.index : undefined

    await startOperation(kind, instruction, {
      afterPageId: afterId,
      insertIndex: insertIndex ?? undefined,
      count: defaultCount,
      operationId: req.operationId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 100),
      requestId: req.requestId,
    })
  }

  async function drainPendingDesigns(): Promise<void> {
    if (!commit || disposed || !hydrated.value || busy.value) return
    try {
      const pendingList = await listPendingSlideDesigns(resourceId)
      for (const req of pendingList) {
        if (busy.value || disposed) break
        await handleDesignRequest(req)
      }
    } catch {
      // 非桌面环境无该命令
    }
  }

  ready = restoreDraft()

  onMounted(() => {
    if (!commit) return
    void (async () => {
      try {
        unlistenDesign = await onSlideDesignRequest(payload => {
          void handleDesignRequest(payload)
        })
      } catch {
        unlistenDesign = null
      }
      if (hydrated.value) await drainPendingDesigns()
    })()
  })

  onBeforeUnmount(() => {
    pending?.abort()
    disposed = true
    unlistenDesign?.()
    unlistenDesign = null
  })

  return {
    state, setMedia, say, visible, active, busy, error, samples, live, lastReview,
    restoring, restoreError, saveError, saving: savingRetry, retryRestore, retrySave, ready,
    submit, action,
    // 统一入口与 MCP 委派/测试入口
    startOperation, runReviewOnly, handleDesignRequest, drainPendingDesigns,
  }
}

/** 供外部（如纯展示）使用的便捷重导出，便于溯源标注。 */
export { buildDesignedDeck, pptMasterProvenance, getLayoutAsset, styleSpecExcerpt, inferDeckDesign }
