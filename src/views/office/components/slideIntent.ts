// 演示对话统一意图路由（纯函数，Node 可测）：
// 区分新建 create、续写 continue、插页 insert、局部重设计 redesign、视觉审查 review、
// 精确直接编辑 direct 与单图增删改 image。明确空白页保留直接行为但携带 explicitBlank 标记。
import type { SlideOperationKind } from '../../../types/slideDesign'
import { imageRequest } from './slideVisualPlan.ts'

export interface SlideIntentDecision {
  kind: SlideOperationKind
  explicitBlank?: boolean
  /** 期望新增页数（续写/插入多页时） */
  count?: number
  /** 1-based 页码（重设计目标页） */
  targetPageNumbers?: number[]
  /** 1-based 插入在该页之后 */
  afterPageNumber?: number
  /** 1-based 插入在该页之前 */
  beforePageNumber?: number
  /** 本次审查是否允许视觉模型外发截图（仅明确肯定指令/明确按钮授权为 true；其余显式 false） */
  visionReview?: boolean
  /** 用户明确否定视觉外发或限定仅本地检查：调用方须撤回持久 media.visionReview，后续不得自动恢复 */
  revokeVisionConsent?: boolean
  reason: string
}

export interface IntentContext {
  hasContent: boolean
  stage: string
  slideCount: number
  /** 当前激活页 0-based 下标（缺省 0） */
  activeSlideIndex?: number
}

const NUM_MAP: Record<string, number> = {
  零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
}

export function parseSlideNumber(raw: string): number | null {
  if (/^\d+$/.test(raw)) return Number(raw)
  const s = raw.replace(/两/g, '二')
  if (s === '十') return 10
  if (s.includes('十')) {
    const [t, o] = s.split('十')
    const tens = t ? (NUM_MAP[t] ?? NaN) : 1
    const ones = o ? (NUM_MAP[o] ?? NaN) : 0
    const n = tens * 10 + ones
    return Number.isFinite(n) ? n : null
  }
  const v = NUM_MAP[s]
  return v !== undefined ? v : null
}

function pageRefs(text: string): number[] {
  const out: number[] = []
  const re = /第\s*([0-9一二三四五六七八九十两]+)\s*页/g
  for (const m of text.matchAll(re)) {
    const n = parseSlideNumber(m[1])
    if (n !== null && n > 0 && !out.includes(n)) out.push(n)
  }
  // 支持“第 2、3 页”或“第 2、3、5 页”这类合并写法
  const combo = text.match(/第\s*((?:\d+|[一二三四五六七八九十两]+)(?:\s*[、,，和及]\s*(?:\d+|[一二三四五六七八九十两]+))+)\s*页/)
  if (combo) {
    for (const part of combo[1].split(/[、,，和及]/)) {
      const n = parseSlideNumber(part.trim())
      if (n !== null && n > 0 && !out.includes(n)) out.push(n)
    }
  }
  return out
}

function extractCount(text: string, fallback: number, stripLocation = false): number {
  const source = stripLocation ? text.replace(/第\s*[0-9一二三四五六七八九十两]+\s*页\s*(?:之?后|之后|后面|之?前|前面)?/g, '') : text
  const m = source.match(/(\d+|[一二三四五六七八九十两]+)\s*页/)
  if (!m) return fallback
  const n = parseSlideNumber(m[1])
  if (!n || n < 1) return fallback
  return Math.min(20, n)
}

const REDESIGN_VERBS = /重设|重新设计|重新排版|重新生成这|重新生成第|重做这|重做第|换(?:一?种|个|一下)?版式|美化|调整版式|改版|重排|优化版式|换个布局|重新布局/
const TEXT_EDIT_PATTERNS = /标题改|标题换|把.{1,20}改成|把.{1,20}改为|将.{1,20}改为|将.{1,20}改成|修改文字|替换文字|改正错别字|改错别字|精简文案|润色文案|精简当前页|润色当前页|改一下措辞|换个说法/
const CONTINUE_RE = /继续生成|继续往下|续写|接着(?:生成|写|做|往下|补充)|再(?:生成|写|做|补充)\s*(?:\d+|[一二三四五六七八九十两]+)\s*页|再写\s*\d+\s*页|多生成\s*\d+\s*页|往后(?:生成|补充)\s*\d*\s*页/
const INSERT_RE = /插入\s*(?:\d+|[一二三四五六七八九十两]+)?\s*页|新增\s*(?:\d+|[一二三四五六七八九十两]+)?\s*页|加\s*(?:\d+|[一二三四五六七八九十两]+)?\s*页|增加\s*(?:\d+|[一二三四五六七八九十两]+)?\s*页|插\s*\d+\s*页|添加要点页|生成标题页/
const NEW_DECK_RE = /(?:做|写|制作|生成|规划|创建|新建|设计|准备).{0,14}(?:一份|一套|一个)?(?:演示|课件|汇报|PPT|ppt|幻灯片)|新建演示|做一份|帮我做一份|重新做一份/

/** 去掉成对引号包裹的内容，避免把“他说‘用视觉模型审查’”一类引用/转述当成当前授权。 */
function stripQuotedSpans(text: string): string {
  return text
    .replace(/“[^”]*”/g, ' ')
    .replace(/「[^」]*」/g, ' ')
    .replace(/『[^』]*』/g, ' ')
    .replace(/"[^"]*"/g, ' ')
}

function isQuestionSentence(textRaw: string, stripped: string): boolean {
  if (/[？?]/.test(textRaw)) return true
  if (/(?:^|[，,\s])(?:能否|能不能|可不可以|可否|是否|行不行|行吗)(?:再|用|允许|把|将|让)?/.test(stripped)) return true
  return /(?:吗|么)[。！!]?$/.test(stripped.trim())
}

/** 显式否定视觉模型或截图外发，或明确限定“只做/仅做本地检查”。否定不跨逗号/句号扩散到后一肯定分句。 */
export function isVisionDenyInstruction(textRaw: string): boolean {
  const text = stripQuotedSpans(textRaw).trim()
  if (!text || isQuestionSentence(textRaw, text)) return false
  if (/(?:不要|别|不许|不允许|禁止|不能|不可|无需|不用|不必|关闭|取消|拒绝)[\u4e00-\u9fa5a-zA-Z0-9]{0,10}?(?:视觉模型|截图)/.test(text)) return true
  if (/(?:只做|仅做|只进行|仅进行)本地(?:规则)?(?:检查|审查|复核)|本地(?:规则)?(?:检查|审查|复核)即可/.test(text)) return true
  return false
}

function isQuestionOrQuoteIntent(textRaw: string, stripped: string): boolean {
  if (isQuestionSentence(textRaw, stripped)) return true
  // 去掉引号后仍是在讨论/评价这段话，而非下达执行指令
  if (stripped !== textRaw && /(?:说|提到|看到|引用|转述|意思|是什么|什么叫|合理|正确|有人|例如|比如|假设|这句话|别人)/.test(stripped)) return true
  return /^[\s:：]*[“「『"].*[”」』"][\s。！!]*$/.test(textRaw)
}

/** 明确肯定指令：祈使/许可句式出现在分句句首，且非否定、非疑问、非纯引用。 */
export function isExplicitVisionAffirmative(textRaw: string): boolean {
  if (isVisionDenyInstruction(textRaw)) return false
  const stripped = stripQuotedSpans(textRaw).trim()
  if (!stripped || isQuestionOrQuoteIntent(textRaw, stripped)) return false
  const useModelRe = /(?:^|[，,。；;\n])\s*(?:请|请帮我|帮我|麻烦)?(?:再|就|直接|现在|然后)?(?:用|使用|让|交给)视觉模型(?:来)?(?:仔细|全面|重新|帮我|帮忙)?(?:审查|检查|复核|评审|看看|看一下|看)/
  if (useModelRe.test(stripped)) return true
  const bareUseRe = /(?:^|[，,。；;\n])\s*(?:就|那|请)?(?:用|使用)视觉模型(?:吧|了)?[。！!]?$/
  if (bareUseRe.test(stripped)) return true
  const enableModelRe = /(?:^|[，,。；;\n])\s*(?:请)?(?:开启|启用)视觉模型(?:审查|检查|复核)/
  if (enableModelRe.test(stripped)) return true
  const sendShotRe = /(?:^|[，,。；;\n])\s*(?:请|请帮我|帮我)?(?:把|将)(?:本地)?截图(?:发送|上传|发给|传给|传至|发至|传|发|给)(?:给|至|到)?视觉模型/
  if (sendShotRe.test(stripped)) return true
  const allowRe = /(?:^|[，,。；;\n])\s*(?:请)?允许(?:把|将)?(?:本地)?截图(?:发送|外发|上传)?(?:给|至|到)?视觉模型|(?:^|[，,。；;\n])\s*(?:请)?允许(?:发送|外发|上传)(?:本地)?截图(?:给|至|到)?视觉模型|(?:^|[，,。；;\n])\s*(?:请)?允许视觉模型(?:审查|检查|复核)/
  return allowRe.test(stripped)
}

/** 选定模板后的独立图片来源询问原文（卡片与对话共用同一句话）。 */
export const IMAGE_SOURCE_QUESTION = '这份 PPT 的图片从哪里来？'

type ParsedMediaChoice = {
  svg: boolean
  gallery: boolean
  web: boolean
  generate: boolean
  density: 'low' | 'medium' | 'high'
  noImage?: boolean
}

export type ImageSourceTextResult =
  | { kind: 'sources'; media: ParsedMediaChoice }
  | { kind: 'bypass' | 'invalid' | 'unavailable'; reason: string }

type ImageSourceKey = 'svg' | 'gallery' | 'web' | 'generate'

type ClauseParse = {
  keys: ImageSourceKey[]
  negated: boolean
  none: boolean
  unknown: boolean
  negWithoutObject: boolean
}

const SOURCE_ALIASES: Array<{ key: ImageSourceKey; re: RegExp }> = [
  { key: 'svg', re: /^本地\s*svg\s*插画/i },
  { key: 'svg', re: /^本地\s*svg/i },
  { key: 'svg', re: /^svg\s*插画/i },
  { key: 'svg', re: /^svg/i },
  { key: 'svg', re: /^矢量插画/ },
  { key: 'svg', re: /^本地插画/ },
  { key: 'svg', re: /^内置插画/ },
  { key: 'svg', re: /^插画/ },
  { key: 'gallery', re: /^我的图库/ },
  { key: 'gallery', re: /^本地图库/ },
  { key: 'web', re: /^公开图库/ },
  { key: 'gallery', re: /^图库/ },
  { key: 'web', re: /^联网配图/ },
  { key: 'web', re: /^网络配图/ },
  { key: 'web', re: /^网络图片/ },
  { key: 'web', re: /^外部图片/ },
  { key: 'web', re: /^搜索图片/ },
  { key: 'web', re: /^网上找图/ },
  { key: 'web', re: /^联网/ },
  { key: 'generate', re: /^ai\s*生图/i },
  { key: 'generate', re: /^ai\s*绘图/i },
  { key: 'generate', re: /^ai\s*画图/i },
  { key: 'generate', re: /^付费\s*生图/ },
  { key: 'generate', re: /^生图/ },
]

const LIST_CONNECTOR_RE = /^(?:以及|还有|和|与|跟|及|、|＋|\+|,|\/|加上|加)/
const AFF_FILLER_RE = /^(?:请帮我|帮我|麻烦|请|我选|我要|我想用|我想|想要|只用|就用|要用|使用|选用|选择|选|用|只|要|开启|允许|加上|加|直接|然后|就|都|也|先|那|谢谢)/
const PARTICLE_RE = /^(?:就好|即可|就行|就可以|可以|吧|呢|了|谢谢)/
const ACK_CLAUSE_RE = /^(?:好的|好|嗯|行|可以|没问题|谢谢)$/
const NEG_LEAD_RE = /^(?:也|都|先|暂|那|请|麻烦|帮我|我|我们|这次|本次|这里)*\s*(?:不使用|不启用|不开启|不开通|不需要|不允许|不许|不要|不用|不想|禁止|关闭|取消|拒绝|别|不)(?:再|去|用|使用|开启|选择|选用|选|要|想)?/
const INTERNAL_NEG_RE = /(?:不要|不用|不想|不使用|不启用|不开启|不开通|不需要|无需|不允许|不许|禁止|关闭|取消|拒绝)/
const NONE_CLAUSE_RE = /不配图|不要图片|不要配图|不用配图|不需要图片|不需要配图|零图片|纯文字(?:排版|版式)?|只要文字|无图版式/

function matchSourceAt(tail: string): { key: ImageSourceKey; len: number } | null {
  for (const alias of SOURCE_ALIASES) {
    const m = tail.match(alias.re)
    if (m) return { key: alias.key, len: m[0].length }
  }
  return null
}

/** 严格消费完整分句：只允许肯定引导词、来源名、连接词与语气词；任何未知片段都不得授权。 */
function tokenizeSourceList(input: string): { keys: ImageSourceKey[]; clean: boolean } {
  const keys: ImageSourceKey[] = []
  let i = 0
  let sawSource = false
  let separated = true
  while (i < input.length) {
    const ch = input[i]
    if (/\s/.test(ch)) { i += 1; continue }
    const tail = input.slice(i)
    const src = matchSourceAt(tail)
    if (src) {
      if (sawSource && !separated) return { keys, clean: false }
      keys.push(src.key)
      sawSource = true
      separated = false
      i += src.len
      continue
    }
    const conn = tail.match(LIST_CONNECTOR_RE)
    if (conn) {
      if (sawSource) separated = true
      i += conn[0].length
      continue
    }
    const filler = tail.match(AFF_FILLER_RE) || tail.match(PARTICLE_RE)
    if (filler) { i += filler[0].length; continue }
    return { keys, clean: false }
  }
  return { keys, clean: true }
}

function parseSourceClause(rawClause: string): ClauseParse {
  const clause = rawClause.trim()
  const empty: ClauseParse = { keys: [], negated: false, none: false, unknown: false, negWithoutObject: false }
  if (!clause) return empty
  if (NONE_CLAUSE_RE.test(clause)) return { ...empty, none: true }

  const neg = clause.match(NEG_LEAD_RE)
  if (neg) {
    const rest = clause.slice(neg[0].length).trim()
    if (!rest) return { ...empty, negated: true, negWithoutObject: true }
    const parsed = tokenizeSourceList(rest)
    if (!parsed.clean) return { ...empty, negated: true, unknown: true }
    if (parsed.keys.length === 0) return { ...empty, negated: true, negWithoutObject: true }
    return { ...empty, negated: true, keys: parsed.keys }
  }

  if (INTERNAL_NEG_RE.test(clause) || /^\s*别/.test(clause)) return { ...empty, unknown: true }
  if (ACK_CLAUSE_RE.test(clause)) return empty
  const parsed = tokenizeSourceList(clause)
  if (!parsed.clean || parsed.keys.length === 0) return { ...empty, unknown: true }
  return { ...empty, keys: parsed.keys }
}

/**
 * 解析图片来源独立步骤中的文字回复（纯函数，Node 可测，fail-closed）：
 * - 只接受完整分句构成的肯定来源列表（含“只用/请用/使用/我的图库加本地 SVG”等明确肯定）；
 * - 否定分句内出现的所有来源一律排除；纯否定或含无对象否定（如“AI 生图，不要用”）不授权；
 * - 问句、犹豫/含糊、条件、选项（“A 或 B”）、未知片段一律留在选择步骤，绝不开启任何来源；
 * - 保留正常多选、不配图与图库/生图可用性判断；“直接生成/确认继续”等绕过尝试一律拒绝。
 */
export function parseImageSourceReply(
  textRaw: string,
  availability: { gallery: boolean; generate: boolean },
  baseDensity: 'low' | 'medium' | 'high' = 'medium',
): ImageSourceTextResult {
  const t = textRaw.trim().replace(/[。！!]+$/, '')
  if (!t) return { kind: 'invalid', reason: '请回复你想使用的图片来源（可多选），或回复“不配图”。' }

  // 1) 问题、条件、选项、犹豫或模糊说法：留在选择步骤，任何来源都不开启
  const isQuestion = /[？?]/.test(t)
    || /吗\s*$/.test(t)
    || /(?:能否|能不能|可不可以|可否|是否|是不是|要不要|怎么|如何|怎样|为什么|哪里|哪些|哪个|收费吗|怎么收费|多少钱|贵不贵|花钱吗|要钱吗)/.test(t)
  const isConditional = /(?:如果|假如|要是|倘若|假设|万一|若是)/.test(t)
  const isChoice = /(?:或者|或是|还是|或)/.test(t)
  const isHesitant = /(?:犹豫|纠结|不确定|说不准|也许|可能|大概|考虑(?:一下)?|想想|再说吧|再想想|担心|顾虑|随便|看情况|都可以|都行|你看着办|不太想)/.test(t)
  if (isQuestion || isConditional || isChoice || isHesitant) {
    const feeHint = /收费|多少钱|贵|花钱|付费|费用/.test(t)
      ? '（关于费用：付费生图只有在你明确选择且渠道已配置时才调用，同一任务不重复提交计费。）'
      : ''
    return {
      kind: 'invalid',
      reason: IMAGE_SOURCE_QUESTION + feeHint + '请给出明确肯定的来源列表（例如“SVG 插画、联网配图”）或明确回复“不配图”；在明确确认前不会启用任何来源。',
    }
  }

  // 2) 按完整分句解析肯定/否定来源，不跨分句扩散否定，也不做全局关键词部分匹配
  const clauses = t.split(/[，,。；;！!？?\n]+/).filter(c => c.trim())
  const positives = new Set<ImageSourceKey>()
  const excluded = new Set<ImageSourceKey>()
  let hasNone = false
  let hasUnknown = false
  let hasNegWithoutObject = false
  for (const rawClause of clauses) {
    const clause = parseSourceClause(rawClause)
    if (clause.none) hasNone = true
    if (clause.unknown) hasUnknown = true
    if (clause.negWithoutObject) hasNegWithoutObject = true
    if (clause.negated) {
      for (const key of clause.keys) excluded.add(key)
    } else if (!clause.none) {
      for (const key of clause.keys) positives.add(key)
    }
  }

  // 3) 无对象否定（如“AI 生图，不要用”）与未知/含糊片段：整体拒绝，绝不部分授权
  if (hasNegWithoutObject || hasUnknown) {
    const bypass = /^(?:请)?(?:直接|马上|立即|快速|默认)?(?:开始|直接|继续)?(?:生成|制作)|^(?:跳过|下一步|继续|确认|确认继续|开始|直接来|好的?|可以|行)$/i.test(t)
    if (positives.size === 0 && bypass) {
      return {
        kind: 'bypass',
        reason: IMAGE_SOURCE_QUESTION + '（可多选来源或明确“不配图”），确认前不能直接生成或跳过这一步。例如回复：“SVG 插画”“联网配图”，或“不配图”。',
      }
    }
    return { kind: 'invalid', reason: '回复中包含无法确认的来源或否定范围。请用完整分句明确列出想用的来源（如“SVG 插画”“联网配图”），或回复“不配图”。' }
  }

  // 4) 不配图（若同时明确给出正向来源，则按正向来源处理）
  if (hasNone && positives.size === 0) {
    return { kind: 'sources', media: { svg: false, gallery: false, web: false, generate: false, density: baseDensity, noImage: true } }
  }

  // 5) 只取肯定分句中的来源，且始终扣除否定分句中的来源
  for (const key of excluded) positives.delete(key)
  if (positives.size > 0) {
    const wantSvg = positives.has('svg')
    const wantGallery = positives.has('gallery')
    const wantWeb = positives.has('web')
    const wantGen = positives.has('generate')
    if (wantGallery && !availability.gallery) {
      return { kind: 'unavailable', reason: '我的图库当前没有可用的作品，暂时无法选用。可以选择 SVG 插画、联网配图，或明确回复“不配图”。' }
    }
    if (wantGen && !availability.generate) {
      return { kind: 'unavailable', reason: 'AI 生图尚未配置可用渠道（需在图片工作室配置默认渠道并开启 Agent 工具），不会启用计费生图。请选择其他来源或“不配图”。' }
    }
    return { kind: 'sources', media: { svg: wantSvg, gallery: wantGallery, web: wantWeb, generate: wantGen, density: baseDensity } }
  }

  // “直接生成/开始生成/确认继续”等未明确来源的绕过尝试：绝不跳过本步骤
  if (/^(?:请)?(?:直接|马上|立即|快速|默认)?(?:开始|直接|继续)?(?:生成|制作)|^(?:跳过|下一步|继续|确认|确认继续|开始|直接来|好的?|可以|行)$/i.test(t)) {
    return {
      kind: 'bypass',
      reason: IMAGE_SOURCE_QUESTION + '（可多选来源或明确“不配图”），确认前不能直接生成或跳过这一步。例如回复：“SVG 插画”“联网配图”，或“不配图”。',
    }
  }

  // 纯否定（给了“不用什么”但没给明确“要用什么”）：记录排除项但留在选择步骤
  if (excluded.size > 0) {
    const excludedLabels = [
      ...(excluded.has('generate') ? ['AI 生图/付费生图'] : []),
      ...(excluded.has('web') ? ['联网配图'] : []),
      ...(excluded.has('gallery') ? ['我的图库'] : []),
      ...(excluded.has('svg') ? ['SVG 插画'] : []),
    ]
    return {
      kind: 'invalid',
      reason: '已了解不使用：' + excludedLabels.join('、') + '（本次不会启用它们）。请继续回复明确想用的来源列表（如“SVG 插画”“联网配图”），或明确回复“不配图”。',
    }
  }

  return { kind: 'invalid', reason: '没有识别出明确的肯定来源选择。请回复明确来源列表（可多选，如“SVG 和联网配图”）或“不配图”，也可在上方卡片勾选后点“确认继续”。' }
}

/** 统一识别用户输入的创作/编辑意图；OfficeAiPanel、runSlideAction 与 useSlideCreation 共用。 */
export function routeSlideIntent(textRaw: string, context: IntentContext): SlideIntentDecision {
  const text = textRaw.trim()
  const activeIdx = context.activeSlideIndex ?? 0
  const count = context.slideCount

  if (!text) return { kind: 'direct', reason: '空输入' }

  // 独立图片来源确认阶段：所有文字回复优先归创作流程处理（不能被单图增删改、重设计或普通 ACP 劫持）
  if (context.stage === 'imagesource') {
    return { kind: 'create', reason: '处于独立图片来源确认阶段，由创作流程接续处理' }
  }

  // 视觉审查与截图外发授权（fail-closed）：
  // 只有剥离引用后的明确肯定指令才授权本轮视觉审查；否定/疑问/引用/普通本地审查一律 visionReview:false（即使旧 media.visionReview=true 也不外发）。
  if (isVisionDenyInstruction(text)) {
    return { kind: 'review', visionReview: false, revokeVisionConsent: true, reason: '用户明确否定视觉外发或限定仅本地检查，撤回旧授权并只做本地审查' }
  }
  const strippedVisionText = stripQuotedSpans(text).trim()
  const mentionsVisionOrShot = /视觉模型|视觉审查|视觉复核|截图|本地(?:规则)?(?:检查|审查|复核)/.test(strippedVisionText)
  if (mentionsVisionOrShot && isQuestionOrQuoteIntent(text, strippedVisionText)) {
    return { kind: 'review', visionReview: false, reason: '疑问或引用不构成截图外发授权，仅做本地规则检查' }
  }
  if (isExplicitVisionAffirmative(text)) {
    return { kind: 'review', visionReview: true, reason: '用户明确肯定指令授权本轮视觉模型审查（仍需模型 supportsVision 与服务端门控）' }
  }
  if (/视觉审查|视觉复核|视觉模型|排版自检|版式检查|检查遮挡|检查对比度|检查.*构图重复|本地规则检查/.test(text)) {
    return { kind: 'review', visionReview: false, reason: '本地视觉规则审查（不外发截图）' }
  }

  // 显式空白页：保留空白行为，不经大纲模型（仍解析“第 N 页后/前”等显式位置）
  if (/(?:插入|新增|添加|新建|加|插)(?:一页|一张|页)?\s*空白(?:页|幻灯片)|空白幻灯片|空白页插入/.test(text)) {
    const blankAfter = text.match(/第\s*([0-9一二三四五六七八九十两]+)\s*页\s*(?:之?后|后面)/)
    const blankBefore = text.match(/第\s*([0-9一二三四五六七八九十两]+)\s*页\s*(?:之?前|前面)/)
    const afterNum = blankAfter ? parseSlideNumber(blankAfter[1]) : null
    const beforeNum = blankBefore ? parseSlideNumber(blankBefore[1]) : null
    return {
      kind: 'insert',
      explicitBlank: true,
      count: 1,
      ...(afterNum !== null && afterNum !== undefined ? { afterPageNumber: afterNum } : {}),
      ...(beforeNum !== null && beforeNum !== undefined ? { beforePageNumber: beforeNum } : {}),
      reason: '用户明确要求插入空白页，保留空白页行为',
    }
  }

  // 单张图片增删改确认卡片（不触发整页插页/重设计）
  if (imageRequest(text)) {
    return { kind: 'image', reason: '单页图片增删改走既有确认卡片' }
  }

  // 精确文字修改始终允许直接编辑（不整页重绘，不覆盖手工版式）
  if (TEXT_EDIT_PATTERNS.test(text) && !/重新设计|重设/.test(text)) {
    return { kind: 'direct', reason: '精确文字修改直接操作' }
  }

  // 局部重设计 / 指定页美化
  if (REDESIGN_VERBS.test(text) && !/演示文稿：统一字体/.test(text)) {
    const pages = pageRefs(text)
    if (pages.length) {
      const valid = pages.filter(n => count <= 0 || n <= count)
      if (valid.length) return { kind: 'redesign', targetPageNumbers: valid, reason: `重设指定第 ${valid.join('、')} 页` }
    }
    if (/当前页|本页|这一页|选中页|这页|当前这张/.test(text)) {
      return { kind: 'redesign', targetPageNumbers: [activeIdx + 1], reason: '重设当前页版式' }
    }
    if (/调整版式|美化这一页|重新排版这页/.test(text)) {
      return { kind: 'redesign', targetPageNumbers: [activeIdx + 1], reason: '调整当前页版式' }
    }
    if (/整份|整套|全套|全篇|所有页|每页/.test(text)) {
      return { kind: 'redesign', reason: '整套演示统一重设计' }
    }
  }
  // 功能区「AI 美化」指令走创作重设计入口
  if (/美化当前演示文稿/.test(text)) {
    return { kind: 'redesign', targetPageNumbers: [activeIdx + 1], reason: '功能区美化请求进入重设计流程' }
  }

  // 续写（必须在新建匹配之前，且先于泛化插页）
  if (CONTINUE_RE.test(text) || /^(?:继续|接着来|接着写)(?:吧|下去|后面.*)?$/.test(text)) {
    return { kind: 'continue', count: extractCount(text, 3), reason: '成稿续写：读取已有文稿与设计后追加新增大纲' }
  }

  // 插入指定位置的新页
  const afterMatch = text.match(/第\s*([0-9一二三四五六七八九十两]+)\s*页\s*(?:之?后|后面)/)
  const beforeMatch = text.match(/第\s*([0-9一二三四五六七八九十两]+)\s*页\s*(?:之?前|前面)/)
  if (afterMatch) {
    const n = parseSlideNumber(afterMatch[1]) ?? 0
    return {
      kind: 'insert',
      afterPageNumber: n,
      count: extractCount(text, 1, true),
      reason: `在第 ${n} 页之后插入新页并走视觉设计`,
    }
  }
  if (beforeMatch) {
    const n = parseSlideNumber(beforeMatch[1]) ?? 1
    return {
      kind: 'insert',
      beforePageNumber: n,
      count: extractCount(text, 1, true),
      reason: `在第 ${n} 页之前插入新页并走视觉设计`,
    }
  }
  if (INSERT_RE.test(text) && !/完整PPT|整份|一整套/.test(text)) {
    const pages = pageRefs(text)
    if (pages.length) {
      return { kind: 'insert', beforePageNumber: pages[0], count: extractCount(text, 1, true), reason: '在指定页位置插入新页并走视觉设计' }
    }
    return { kind: 'insert', afterPageNumber: activeIdx + 1, count: extractCount(text, 1), reason: '在当前页后插入新页并走视觉设计' }
  }

  // 明确新建整份演示（排除续写/插页/单页指令）
  if (NEW_DECK_RE.test(text) && !/当前页|本页|这一页|选中|第\s*[0-9一二三四五六七八九十两]+\s*页|插入|续写/.test(text)) {
    return { kind: 'create', reason: '新建演示文稿请求' }
  }

  if (context.stage === 'conversation' || context.stage === 'outline' || context.stage === 'outlining' || context.stage === 'template' || context.stage === 'imagesource' || context.stage === 'preview' || context.stage === 'paused') {
    return { kind: 'create', reason: '处于进行中的大纲/模板/图片来源对话阶段，由创作流程接续处理' }
  }

  // 问题咨询与纯文字要求交给普通 ACP
  if (count > 0 && !context.hasContent) {
    return { kind: 'create', reason: '空文稿上的创作输入' }
  }
  return { kind: 'direct', reason: '非创作指令，交给普通 ACP 编辑或问答' }
}
