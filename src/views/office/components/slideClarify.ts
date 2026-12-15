// 演示需求确认：让一次补全先分析用户请求，再生成 2–4 个取舍问题。
// GenOffice 用 ask_clarification 让模型动态提问；这里用同样的思路，
// LLM 失败时回退到默认 3 问（场景 / 受众 / 重点）。
import { lightrAgentService } from '../../../services/lightrAgentService'
import { extractJsonObject } from './deckPlan'

export interface SlideClarifyQuestion {
  id: string
  question: string
  options: string[]
  multiple?: boolean
}

export interface SlideClarifyAnswer {
  id: string
  question: string
  answer: string[]
}

/** LLM 不可用时的兜底问题（浏览器 / 未配置模型 / 解析失败） */
export const DEFAULT_CLARIFY_QUESTIONS: SlideClarifyQuestion[] = [
  {
    id: 'scenario',
    question: '这次演示的使用场景是什么？',
    options: ['工作汇报', '产品发布 / 路演', '培训 / 分享', '其他'],
  },
  {
    id: 'audience',
    question: '主要给谁看？',
    options: ['公司高层 / 决策者', '部门团队', '客户 / 合作伙伴', '外部公众'],
  },
  {
    id: 'focus',
    question: '内容重点放在哪里？',
    options: ['目标完成情况', '关键里程碑', '数据与增长', '风险与下一步'],
    multiple: true,
  },
]

export const CLARIFY_SYSTEM = [
  '你是资深演示文稿策划。阅读用户的第一条请求，判断还缺哪些关键信息，生成 2–4 个「取舍型」问题。',
  '要求：',
  '- 用户已经说清楚的信息不要再问；',
  '- 覆盖受众、使用场景、内容重点、语气（按需选择，不必全问）；',
  '- 每题 2–5 个选项，选项必须真正不同、可直接点选，不要「是/否」；',
  '- 最多 1 题多选；',
  '- id 用英文小写：audience / scenario / focus / tone / length；',
  '- 中文，问题不超过 24 字，选项不超过 16 字；',
  '- 只输出 JSON，不要代码块或解释：',
  '{"questions":[{"id":"audience","question":"...","options":["..."],"multiple":false}]}',
].join('\n')

function asText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

/** 结构规划的问题生成 prompt（导出便于本地校验） */
export function buildClarifyPrompt(request: string): string {
  return `用户请求：${request.slice(0, 1200)}\n如果请求已经非常明确，只问 2 个最关键的取舍。`
}

/** 把模型 JSON 规整成问卷；导出便于本地校验 */
export function normalizeClarifyQuestions(value: unknown): SlideClarifyQuestion[] {
  if (!value || typeof value !== 'object') return []
  const raw = (value as { questions?: unknown }).questions
  if (!Array.isArray(raw)) return []

  const questions: SlideClarifyQuestion[] = []
  const seen = new Set<string>()
  let multipleUsed = false
  for (const item of raw.slice(0, 4)) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const question = asText(record.question, 40)
    if (!question) continue
    const options = Array.isArray(record.options)
      ? record.options
          .map((option) => asText(option, 20))
          .filter((option) => option.length > 0)
          .slice(0, 5)
      : []
    if (options.length < 2) continue
    let id = asText(record.id, 24).toLowerCase().replace(/[^a-z0-9_-]+/g, '-')
    if (!id) id = `q${questions.length + 1}`
    if (seen.has(id)) id = `${id}-${questions.length + 1}`
    seen.add(id)
    const multiple = record.multiple === true && !multipleUsed
    if (multiple) multipleUsed = true
    questions.push({ id, question, options, ...(multiple ? { multiple } : {}) })
  }
  return questions.length >= 2 ? questions : []
}

/** 分析用户请求，生成问卷；失败/结构不可用时返回空数组，由调用方回退默认问题 */
export async function analyzeSlideClarifications(
  request: string,
): Promise<SlideClarifyQuestion[]> {
  const completion = await lightrAgentService.complete({
    system: CLARIFY_SYSTEM,
    prompt: buildClarifyPrompt(request),
    maxTokens: 1500,
    temperature: 0.4,
  })
  const parsed = extractJsonObject(completion.text)
  return parsed ? normalizeClarifyQuestions(parsed) : []
}
