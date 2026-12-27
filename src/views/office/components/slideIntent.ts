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

/** 统一识别用户输入的创作/编辑意图；OfficeAiPanel、runSlideAction 与 useSlideCreation 共用。 */
export function routeSlideIntent(textRaw: string, context: IntentContext): SlideIntentDecision {
  const text = textRaw.trim()
  const activeIdx = context.activeSlideIndex ?? 0
  const count = context.slideCount

  if (!text) return { kind: 'direct', reason: '空输入' }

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

  if (context.stage === 'conversation' || context.stage === 'outline' || context.stage === 'outlining' || context.stage === 'template' || context.stage === 'preview' || context.stage === 'paused') {
    return { kind: 'create', reason: '处于进行中的大纲/模板对话阶段，由创作流程接续处理' }
  }

  // 问题咨询与纯文字要求交给普通 ACP
  if (count > 0 && !context.hasContent) {
    return { kind: 'create', reason: '空文稿上的创作输入' }
  }
  return { kind: 'direct', reason: '非创作指令，交给普通 ACP 编辑或问答' }
}
