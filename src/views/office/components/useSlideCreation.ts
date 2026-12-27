import { computed, onBeforeUnmount, reactive, ref, type Ref } from 'vue'
import type { OfficeAgentMessage } from '../../../composables/useOfficeAgent'
import { slideCreationKey } from '../../../services/officeDrafts'
import { officeReferencePrompt, type OfficeReference } from '../../../services/officeReferences'
import type { SlidePage } from '../../../types/office'
import { createId } from '../../../utils/id'
import type { DeckSpec } from './deckTemplates'
import { resolveMedia, type MediaOptions } from './slideMedia'
import { defaultMedia, visualPages } from './slideVisualPlan'
import { batchCount, buildDesignedDeck, customTheme, templateChoices } from './slideDesign'
import { planConversation, refinePage } from './slidePlanner'
import { qcSlidePages } from './slideQc'
import { type SlideTheme } from './slideTheme'

type Stage = 'conversation' | 'outlining' | 'outline' | 'template' | 'preview' | 'generating' | 'paused' | 'review' | 'done'
export type CommitPage = (page: SlidePage, index: number, runId: string, expected?: SlidePage, theme?: SlideTheme) => Promise<void>

interface Draft {
  media: MediaOptions
  usedMedia: Record<number, string>
  batch: number
  stage: Stage
  spec: DeckSpec | null
  runId: string
  progress: number
  history: string[]
  transcript: OfficeAgentMessage[]
  issues: string[]
  note: string
}

function fresh(): Draft {
  return { media: defaultMedia(), usedMedia: {}, batch: 0, stage: 'conversation', spec: null, runId: createId('author'), progress: 0,
    history: [], transcript: [], issues: [], note: '' }
}

function restore(key: string): Draft {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null') as Draft | null
    if (!value?.runId || !Array.isArray(value.transcript)) return fresh()
    value.media ??= { ...defaultMedia(), web: (value as Draft & { searchImages?: boolean }).searchImages === true }
    value.usedMedia ??= {}
    if (value.stage === 'generating' || value.stage === 'review') value.stage = 'paused'
    if (value.stage === 'outlining') value.stage = value.spec ? 'outline' : 'conversation'
    return value
  } catch {
    return fresh()
  }
}

export function useSlideCreation(
  resourceId: string,
  messages: Ref<OfficeAgentMessage[]>,
  commit: CommitPage | undefined,
) {
  const key = slideCreationKey(resourceId)
  const state = reactive(commit ? restore(key) : fresh())
  messages.value.push(...state.transcript)
  const live = ref<DeckSpec | null>(null)
  const samples = ref<SlidePage[]>([])
  const busy = ref(false)
  const error = ref('')
  const visible = computed(() => !!commit && (state.history.length > 0 || !!error.value || busy.value))
  const active = computed(() => visible.value && state.stage !== 'done')
  let pending: AbortController | undefined
  let disposed = false
  let lastAction = ''
  const prepared = new Map<number, SlidePage>()

  function persist() {
    if (!commit || disposed) return
    try {
      // 图片仅由编辑器草稿保存，避免重复写入大尺寸 data URL。
      localStorage.setItem(key, JSON.stringify(state, (field, value) =>
        field === 'imageSrc' || field === 'imageCredit' ? undefined : value))
    } catch {
      error.value = '创作进度未能保存，请检查本地存储空间。'
    }
  }

  function say(role: 'assistant' | 'user', content: string) {
    const message: OfficeAgentMessage = { id: createId('slide-chat'), role, content, tools: [], status: 'done' }
    messages.value.push(message)
    state.transcript.push(message)
  }

  function resetPages() {
    // 更换设计或大纲会产生一批新的任务 ID，重新选择后才允许计费。
    state.media.generate = false
    prepared.clear()
    state.usedMedia = {}
    samples.value = []
    state.progress = 0
    state.issues = []
    state.runId = createId('author')
  }

  function check(signal: AbortSignal) {
    if (disposed || signal.aborted) throw new Error('已暂停')
  }

  async function plan(signal: AbortSignal) {
    state.stage = 'outlining'
    state.note = '正在梳理内容…'
    const result = await planConversation(state.history, state.spec, partial => {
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
      resetPages()
      state.spec = result.spec
      state.stage = 'outline'
      state.note = '想调整哪些页？可以直接告诉我，也可以确认大纲。'
    }
  }

  function setMedia(next: MediaOptions) {
    if (busy.value || state.stage !== 'preview') return
    state.media = { ...next }
    prepared.clear()
    samples.value = []
    state.issues = []
    state.usedMedia = {}
    state.note = '配图偏好已更新，可以先看样页。'
    persist()
  }

  async function prepareVisual(spec: DeckSpec, index: number, position: number, signal: AbortSignal) {
    const item = { ...spec.pages[index] }
    const options = { ...state.media }
    const used = new Set(Object.entries(state.usedMedia)
      .filter(([key]) => Number(key) !== index).map(([, id]) => id))
    state.note = '正在为第 ' + (index + 1) + ' 页准备配图…'
    const query = item.imageQuery?.trim() || item.title
    const asset = await resolveMedia(query, options, state.runId + '-' + index, used, signal, item.title)
    check(signal)
    const { fitSlideImage, illustrateSlide } = await import('./slideIllustration')
    check(signal)
    if (item.kind === 'content') item.layout = position % 2 ? 'image-right' : 'image-left'
    if (asset) {
      if (options.generate && asset.source !== 'generate') {
        state.issues.push('第 ' + (index + 1) + ' 页 · 生图未成功，已选择其他来源')
      }
      try {
        item.imageSrc = await fitSlideImage(asset.src, item)
        item.imageCredit = asset.credit
        state.usedMedia[index] = asset.id
      } catch {
        // 图片解码失败时按用户允许的来源回退。
      }
    }
    if (!item.imageSrc && options.svg) {
      try {
        const pages = [...spec.pages]
        pages[index] = item
        item.imageSrc = await illustrateSlide({ ...spec, pages }, index)
        item.imageCredit = '本地 SVG 插画'
      } catch {
        // 本机无法渲染时保留正文。
      }
    }
    check(signal)
    if (!item.imageSrc) state.issues.push('第 ' + (index + 1) + ' 页 · 没有合适素材，已使用无图版式')
    else if (!state.usedMedia[index] && (options.generate || options.web || options.gallery)) {
      state.issues.push('第 ' + (index + 1) + ' 页 · 未找到合适图片，使用本地插画')
    }
    persist()
    return item
  }

  async function pageAt(index: number, signal: AbortSignal) {
    const cached = prepared.get(index)
    if (cached) return cached
    const spec = state.spec!
    state.note = '正在设计第 ' + (index + 1) + ' 页 · ' + spec.pages[index].title
    const position = visualPages(spec, state.media).indexOf(index)
    const item = position >= 0
      ? await prepareVisual(spec, index, position, signal)
      : (await refinePage(spec, index, signal)).pages[index]
    check(signal)
    const page = buildDesignedDeck({ ...spec, pages: [item] })[0]
    if (item.source && !page.notes?.includes(item.source)) {
      page.notes = [page.notes, '来源：' + item.source].filter(Boolean).join('\n')
    }
    page.id = state.runId + '-' + index
    const qc = qcSlidePages([page])
    prepared.set(index, qc.pages[0])
    for (const issue of qc.issues) state.issues.push('第 ' + (index + 1) + ' 页 · ' + issue)
    return qc.pages[0]
  }

  async function generate(signal: AbortSignal) {
    if (!commit || !state.spec) return
    state.stage = 'generating'
    persist()
    while (state.progress < state.spec.pages.length) {
      const index = state.progress
      const page = await pageAt(index, signal)
      check(signal)
      await commit(page, index, state.runId, undefined, state.spec.theme)
      state.progress++
      persist()
      check(signal)
      await new Promise(resolve => setTimeout(resolve, 60))
      check(signal)
    }
    state.stage = 'review'
    const seen = new Set<string>()
    state.spec.pages.forEach((item, index) => {
      if (seen.has(item.title)) state.issues.push('第 ' + (index + 1) + ' 页 · 标题重复，请核对')
      seen.add(item.title)
    })
    const summary = '已完成 ' + state.progress + ' 页。仅做规则检查。'
    state.note = summary + (state.issues.length ? '\n' + state.issues.join('\n') : '可以继续告诉我需要修改的地方。')
    state.stage = 'done'
    samples.value = []
    prepared.clear()
    say('assistant', state.note)
  }

  async function action(name: string, theme?: SlideTheme) {
    if (!commit || disposed) return
    if (name === 'pause') {
      state.note = '正在暂停，等待当前操作结束…'
      pending?.abort()
      return
    }
    if (busy.value) return
    if (name === 'retry') name = lastAction || 'plan'
    const spec = state.spec
    const stage = state.stage
    if (name === 'restart') {
      resetPages()
      Object.assign(state, fresh())
      error.value = ''
      persist()
      return
    }
    if (name === 'back' && spec && ['preview', 'template', 'paused'].includes(stage)) {
      state.stage = stage === 'preview' ? 'template' : 'outline'
      state.note = ''
      resetPages()
      error.value = ''
      persist()
      return
    }
    if (name === 'confirm' && stage === 'outline' && spec) {
      state.stage = 'template'
      state.batch = 0
      state.note = '根据大纲选择模板，或描述你想要的风格。'
      say('assistant', '已确认 ' + spec.pages.length + ' 页大纲。')
      persist()
      return
    }
    if (name === 'choose' && theme && spec && (stage === 'template' || stage === 'preview')) {
      resetPages()
      spec.theme = theme
      state.stage = 'preview'
      state.note = '已选「' + theme.name + '」，可先看样页或直接生成。'
      error.value = ''
      persist()
      return
    }
    if (name === 'plan' && !['conversation', 'outline'].includes(stage)) return
    if (name === 'preview' && stage !== 'preview') return
    if (name === 'generate' && stage !== 'preview') return
    if (name === 'resume' && stage !== 'paused') return
    if (!['plan', 'preview', 'generate', 'resume'].includes(name)) return
    lastAction = name
    pending = new AbortController()
    const signal = pending.signal
    busy.value = true
    error.value = ''
    try {
      if (name === 'plan') await plan(signal)
      else if (name === 'preview' && spec) {
        const indices = [0, spec.pages.findIndex(p => p.kind === 'content'),
          spec.pages.findIndex(p => ['chart', 'table', 'comparison', 'kpi'].includes(p.kind))]
        samples.value = []
        for (const i of new Set([...indices, 1, 2])) {
          if (i < 0 || i >= spec.pages.length || samples.value.length >= 3) continue
          samples.value.push(await pageAt(i, signal))
        }
        state.note = '样页已就绪。可以调整风格或开始生成。'
      } else await generate(signal)
    } catch (cause) {
      if (state.stage === 'generating') {
        state.stage = 'paused'
        lastAction = 'resume'
      } else state.stage = stage
      state.note = signal.aborted ? '已暂停，可继续。' : ''
      if (!signal.aborted) error.value = cause instanceof Error ? cause.message : String(cause)
    } finally {
      live.value = null
      busy.value = false
      pending = undefined
      persist()
    }
  }

  async function submit(text: string, sources: OfficeReference[], hasContent: boolean) {
    if (!commit || busy.value) return false
    const create = !/当前页|本页|这一页|选中|第\s*[一二三四五六七八九十0-9]+\s*页/.test(text) && /(?:做|写|制作|生成|规划|创建|新建|设计|准备).{0,12}(?:一份|一套|演示|课件|汇报|ppt|幻灯片|大纲)|新建演示/i.test(text)
    if (!active.value && !create && (hasContent || state.stage === 'done' || /当前页|本页|调整版式|精简文案|添加要点页|生成标题页/.test(text))) return false
    const reference = await officeReferencePrompt(sources)
    if (disposed) return true
    if (state.stage === 'done') await action('restart')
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
    } else if ((stage === 'template' || stage === 'preview') && !/大纲|章节|合并|拆分|删.*页|增加.*页|提前|移到|放到|标题改为|补充|改写|重排/.test(input)) {
      const ordinal = input.match(/^(?:选|选择|用|使用)?第?([一二三四1234])(?:个|款|套|张)?(?:模板)?$/)?.[1]
      if (/推荐哪个|怎么选|有什么区别|[？?]$/.test(input)) {
        const choice = templateChoices(state.spec!, 0)[0]
        say('assistant', '建议选「' + choice.name + '」。如果合适，请点击模板或回复模板名称。')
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
        if (chosen === state.spec!.theme && !input.includes(chosen.name)) {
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

  onBeforeUnmount(() => {
    pending?.abort()
    disposed = true
  })
  return { state, setMedia, say, visible, active, busy, error, samples, live, submit, action }
}
