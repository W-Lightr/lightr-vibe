// 仿写（P0）：把参考 docx 解析出的 Tiptap JSON 抽成「文档画像」，
// 再拼成写给 Office Agent 的仿写指令。
//
// 设计：结构与版式用确定性提取（不花模型 token），行文风格只在指令里给
// 抽样片段与特征；真正写正文交给 Agent（office_apply_ops）。
import type { JSONContent } from '@tiptap/core'
import type { PageSetup } from '../types/office'
import { academicStyle } from '../utils/academicStyle'

export type ProfileRole = 'title' | 'h1' | 'h2' | 'h3'

const ROLES: ProfileRole[] = ['title', 'h1', 'h2', 'h3']

export interface ProfileSection {
  role: ProfileRole
  /** 参考文档里的原标题（用户可改） */
  text: string
  paragraphs: number
  chars: number
  /** 该节首段开头片段，仅作行文风格参考 */
  sample?: string
}

export interface ProfileTable {
  /** 出现在第几节之后（section 下标；-1 = 正文之前） */
  afterSection: number
  headers: string[]
  columns: Array<'number' | 'date' | 'text'>
}

export interface ProfileStyle {
  font: string
  size: number
  line: number
}

export interface DocProfile {
  version: 1
  title: string
  sections: ProfileSection[]
  /** 第一个标题之前的正文段落数 */
  preamble: number
  tables: ProfileTable[]
  totalChars: number
  assets: {
    abstract: boolean
    toc: boolean
    references: boolean
    /** 标题编号体系：第X章 / 一、 / 1.1 / 1. / none */
    numbering: string
  }
  layout: {
    pageSetup: PageSetup
    roles: Partial<Record<ProfileRole, ProfileStyle>>
  }
  /** 导入时被编辑器模型丢弃的内容（页眉页脚等），用于如实提示 */
  skipped: string[]
}

/** 中文按字计、英文按词计；只用于给出篇幅感知，不要求精确。 */
export function countChars(text: string): number {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length
  const words = (text.match(/[A-Za-z0-9]+/g) ?? []).length
  return cjk + words
}

function textOf(node: JSONContent): string {
  if (typeof node.text === 'string') return node.text
  return (node.content ?? []).map(textOf).join('')
}

function roleOf(node: JSONContent, isFirstBlock: boolean): ProfileRole | null {
  if (node.type !== 'heading') return null
  const attrs = node.attrs ?? {}
  const declared = attrs.academicRole
  if (typeof declared === 'string' && (ROLES as string[]).includes(declared)) {
    return declared as ProfileRole
  }
  const level = Number(attrs.level)
  // 导入的 docx 只有 level：文首一级标题按标题处理，其余按层级映射。
  if (isFirstBlock && level === 1) return 'title'
  if (level >= 3) return 'h3'
  if (level === 2) return 'h2'
  return 'h1'
}

function firstTextStyle(node: JSONContent): { font?: string; size?: number } {
  for (const child of node.content ?? []) {
    for (const mark of child.marks ?? []) {
      if (mark.type !== 'textStyle') continue
      const attrs = mark.attrs ?? {}
      const font = typeof attrs.fontFamily === 'string' ? attrs.fontFamily.replace(/"/g, '').split(',')[0]?.trim() : undefined
      const rawSize = typeof attrs.fontSize === 'string' ? Number.parseFloat(attrs.fontSize) : undefined
      if (font || (rawSize && Number.isFinite(rawSize))) {
        return { font: font || undefined, size: rawSize && Number.isFinite(rawSize) ? rawSize : undefined }
      }
    }
    const nested = firstTextStyle(child)
    if (nested.font || nested.size) return nested
  }
  return {}
}

function rowTexts(row: JSONContent): string[] {
  return (row.content ?? []).map((cell) => textOf(cell).trim())
}

function columnType(values: string[]): 'number' | 'date' | 'text' {
  const filled = values.filter((value) => value.trim() !== '')
  if (!filled.length) return 'text'
  if (filled.every((value) => /^\d{4}[-/年.]\d{1,2}/.test(value))) return 'date'
  if (filled.every((value) => /^[-+]?[\d,]+(\.\d+)?%?$/.test(value))) return 'number'
  return 'text'
}

function detectNumbering(sections: ProfileSection[]): string {
  const headings = sections.filter((section) => section.role !== 'title').map((section) => section.text)
  const pick = (pattern: RegExp) => headings.filter((text) => pattern.test(text)).length
  const candidates: Array<[string, number]> = [
    ['第X章', pick(/^第[一二三四五六七八九十百]+[章节]/)],
    ['一、', pick(/^[一二三四五六七八九十]+、/)],
    ['1.1', pick(/^\d+\.\d+/)],
    ['1.', pick(/^\d+[、.]\s*/)],
  ]
  const best = candidates.sort((a, b) => b[1] - a[1])[0]
  return best && best[1] > 0 ? best[0] : 'none'
}

function includesAny(text: string, words: string[]): boolean {
  return words.some((word) => text.includes(word))
}

/**
 * 参考文档的标题层级经常整体下移（例如全部是「标题 2」）。
 * 没有 title/h1 时整体上提一级，保证生成文档至少有一个一级标题。
 */
function normalizeSectionRoles(sections: ProfileSection[]): void {
  const levels: Record<ProfileRole, number> = { title: 0, h1: 1, h2: 2, h3: 3 }
  const hasTitle = sections.some((section) => section.role === 'title')
  const minLevel = Math.min(...sections.map((section) => levels[section.role]))
  if (hasTitle || minLevel <= 1) return
  const shift = minLevel - 1
  for (const section of sections) {
    const next = levels[section.role] - shift
    section.role = next <= 1 ? 'h1' : next === 2 ? 'h2' : 'h3'
  }
}

/** 从 Tiptap JSON + 页面设置抽取画像（纯函数，不触 IO）。 */
export function buildDocProfile(
  content: JSONContent,
  pageSetup: PageSetup,
  options: { title?: string; skipped?: string[] } = {},
): DocProfile {
  const sections: ProfileSection[] = []
  const tables: ProfileTable[] = []
  const samples: string[] = []
  let current: ProfileSection | null = null
  let preamble = 0
  let totalChars = 0
  let firstBlock = true

  for (const node of content.content ?? []) {
    const isFirst = firstBlock
    firstBlock = false
    const role = roleOf(node, isFirst && !sections.length)
    if (role) {
      current = { role, text: textOf(node).trim(), paragraphs: 0, chars: 0 }
      sections.push(current)
      continue
    }
    if (node.type === 'table') {
      const rows = node.content ?? []
      const headers = rows.length ? rowTexts(rows[0]) : []
      const bodyRows = rows.slice(1).map(rowTexts)
      tables.push({
        afterSection: sections.length - 1,
        headers,
        columns: headers.map((_, index) => columnType(bodyRows.map((row) => row[index] ?? ''))),
      })
      continue
    }
    if (node.type === 'paragraph' || node.type === 'heading') {
      const text = textOf(node).trim()
      const chars = countChars(text)
      totalChars += chars
      if (!current) {
        if (text) preamble += 1
        continue
      }
      if (text) {
        current.paragraphs += 1
        current.chars += chars
        if (!current.sample) current.sample = text.slice(0, 80)
      }
    }
  }

  const allText = [options.title ?? '', ...sections.map((section) => section.text), ...samples].join('\n') +
    '\n' + (content.content ?? []).map(textOf).join('\n')

  const roleStyles: Partial<Record<ProfileRole, ProfileStyle>> = {}
  normalizeSectionRoles(sections)
  for (const node of content.content ?? []) {
    const role = roleOf(node, false)
    if (!role || roleStyles[role]) continue
    const style = firstTextStyle(node)
    const preset = academicStyle(role)
    roleStyles[role] = {
      font: style.font || preset?.font || 'SimSun',
      size: style.size || preset?.size || 12,
      line: Number((node.attrs as { lineHeight?: string } | undefined)?.lineHeight) || preset?.line || 1.5,
    }
  }

  return {
    version: 1,
    title: options.title?.trim() || sections.find((section) => section.role === 'title')?.text || '参考文档',
    sections,
    preamble,
    tables,
    totalChars,
    assets: {
      abstract: includesAny(allText, ['摘要', 'abstract', 'Abstract']),
      toc: includesAny(allText, ['目录', 'contents', 'Contents']),
      references: includesAny(allText, ['参考文献', 'references', 'References', 'Bibliography']),
      numbering: detectNumbering(sections),
    },
    layout: { pageSetup, roles: roleStyles },
    skipped: options.skipped ?? [],
  }
}

export interface ImitationSection {
  role: ProfileRole
  text: string
  paragraphs: number
  sample?: string
}

export interface ImitationOptions {
  topic: string
  /** 目标总字数（0 = 不限，只按参考结构） */
  totalChars: number
  /** 补充要求，例如读者、必须包含的要点 */
  notes: string
  sections: ImitationSection[]
}

const ROLE_LABEL: Record<ProfileRole, string> = { title: '标题', h1: '一级标题', h2: '二级标题', h3: '三级标题' }
const ROLE_ATTR: Record<ProfileRole, string> = { title: 'title', h1: 'h1', h2: 'h2', h3: 'h3' }

/** 拼出写给 Office Agent 的仿写指令；参考文档只给结构与风格，不给原文段落。 */
export function buildImitationPrompt(profile: DocProfile, options: ImitationOptions): string {
  const outline = options.sections
    .map((section, index) => {
      const sample = section.sample ? `\n   参考开头（仅学口吻，不要复述）：${section.sample}` : ''
      const budget = section.paragraphs > 0 ? `约 ${section.paragraphs} 段` : '按需'
      return `${index + 1}. ${ROLE_LABEL[section.role]}「${section.text}」（${budget}）${sample}`
    })
    .join('\n')

  const tableLines = profile.tables
    .map((table, index) => {
      const columnText = table.columns.map((type) => ({ number: '数字', date: '日期', text: '文本' }[type])).join(' / ')
      return `- 表 ${index + 1}：放在第 ${table.afterSection + 1} 节之后；表头 ${JSON.stringify(table.headers)}；列类型 ${columnText}`
    })
    .join('\n')

  const assets = [
    profile.assets.abstract ? '摘要' : '',
    profile.assets.toc ? '目录' : '',
    profile.assets.references ? '参考文献' : '',
  ].filter(Boolean)

  const numberingNote =
    profile.assets.numbering === 'none'
      ? '标题编号沿用参考文档（无明显编号）'
      : `标题编号沿用参考文档的「${profile.assets.numbering}」写法`

  const notes = options.notes.trim()
  const budget = options.totalChars > 0 ? `目标总篇幅约 ${options.totalChars} 字，允许 ±20%。` : '篇幅按参考结构自然展开。'
  const hasTitle = options.sections.some((section) => section.role === 'title')
  const titleNote = hasTitle
    ? ''
    : `参考文档没有独立标题：请在文首补写标题「${options.topic.trim()}」，用 heading(level=1, academicRole="title")。`

  const lines: Array<string | null> = [
    `请仿照下面这份参考文档的结构与行文风格，围绕新主题写作。参考文档只提供结构与风格，禁止照抄原句。`,
    ``,
    `新主题：${options.topic.trim()}`,
    budget,
    notes ? `补充要求：${notes}` : null,
    ``,
    `## 结构（按顺序写入，标题文字已由用户确认）`,
    hasTitle ? null : titleNote,
    outline,
    `若某个标题与新主题明显不匹配，可在保持层级和章节数量的前提下改名；不要增删章节。`,
    ``,
    tableLines ? `## 表格\n${tableLines}\n表头可按新主题调整，保持列数与列的数据类型。` : null,
    assets.length ? `参考文档还包含：${assets.join('、')}，如与主题匹配请一并按同样位置安排。` : null,
    `${numberingNote}。`,
    `版式：文首标题用 heading(level=1, academicRole="title")；一级/二级/三级标题用 academicRole="h1"/"h2"/"h3"；正文用 paragraph。字号、字体、行距由编辑器按学术版式套用，不要用空格缩进，不要手写页眉页脚。`,
    ``,
    `## 行文要求`,
    `- 语气与句式贴近参考片段，但内容必须是新主题的原创表述。`,
    `- 数据不确定时标注“示例”，不要编造精确数字或来源。`,
    `- 同类条目（模块职责、参数、对比数据）用原生表格，不要写 Markdown 管道表格。`,
    ``,
    `## 执行方式`,
    `1. 先调用 office_get_document 读取当前文档片段（block 索引 + 文本，长文档分页读）；当前为空时直接开始。`,
    `2. 用 replace_document 写入标题与全部章节骨架（只写标题，不写正文）。`,
    `3. 再逐节用 office_apply_ops 补全正文，每节写完核对篇幅；需要时插入表格。`,
    `4. 全部写完后通读一遍，检查标题层级、编号与表格是否与画像一致。`,
  ]
  return lines.filter((line): line is string => line !== null).join('\n')
}

/** 指令气泡里展示给用户的短标题（不把整段 prompt 贴进对话）。 */
export function imitationDisplay(profile: DocProfile, topic: string): string {
  return `仿照《${profile.title}》的结构与风格，围绕「${topic.trim()}」写一份文档（${profile.sections.length} 节）`
}

export { ROLE_ATTR, ROLE_LABEL }
