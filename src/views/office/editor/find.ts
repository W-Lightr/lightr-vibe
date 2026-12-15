// 查找引擎：在 Tiptap/ProseMirror 文档上做纯文本查找，支持大小写/全字/正则。
// why: FindPanel 只负责 UI；匹配计算保持纯函数，便于面板重开/条件变化时复用。
// 简化自 GenOffice apps/docs/src/renderer/editor/find.ts（不做通配符与全半角折叠）。

import type { Node as PmNode } from '@tiptap/pm/model'

export type FindMode = 'literal' | 'regex'

export interface FindOptions {
  matchCase: boolean
  wholeWord: boolean
  mode: FindMode
}

export interface FindMatch {
  from: number
  to: number
  text: string
  /** 所在文本块的扁平文本，用于结果列表预览 */
  blockText: string
  /** 命中在 blockText 内的偏移 */
  offset: number
  /** 文本节点的起始位置（用于跨节点命中） */
  nodeFrom: number
  nodeTo: number
}

interface TextSegment {
  text: string
  from: number
  to: number
  blockText: string
  offset: number
}

const isWordChar = (ch: string | undefined): boolean => !!ch && /[\p{L}\p{N}_]/u.test(ch)

/** 把文档拍平成多个文本片段；每个片段都带着精确的 ProseMirror 位置 */
function collectSegments(doc: PmNode): TextSegment[] {
  const segments: TextSegment[] = []
  doc.descendants((node, pos) => {
    if (node.isText && node.text) {
      segments.push({
        text: node.text,
        from: pos,
        to: pos + node.nodeSize,
        blockText: node.text,
        offset: 0,
      })
      return
    }
    if (node.isTextblock && node.content.size > 0) {
      // 合并块内文本，供结果预览与跨节点命中判断；段内的 blockText/offset 在后面回填
      let blockText = ''
      node.forEach((child) => {
        if (child.isText && child.text) blockText += child.text
      })
      const start = segments.length
      let flat = 0
      for (let i = start; i < segments.length; i += 1) {
        segments[i].blockText = blockText
        segments[i].offset = flat
        flat += segments[i].text.length
      }
    }
  })
  return segments
}

/** 合并连续文本节点：跨 mark 边界的同一个词也应算一次命中 */
function mergeAdjacent(segments: TextSegment[]): TextSegment[] {
  const merged: TextSegment[] = []
  for (const segment of segments) {
    const previous = merged[merged.length - 1]
    if (previous && previous.to === segment.from) {
      previous.text += segment.text
      previous.to = segment.to
    } else {
      merged.push({ ...segment })
    }
  }
  return merged
}

function buildRegExp(query: string, options: FindOptions): RegExp | null {
  if (!query) return null
  const source = options.mode === 'regex' ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const word = options.wholeWord && options.mode === 'literal' ? `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])` : source
  try {
    return new RegExp(word, options.mode === 'regex' ? 'gu' : options.matchCase ? 'g' : 'gi')
  } catch {
    return null
  }
}

/**
 * 扫描整篇文档，返回按位置排序的匹配。
 * regex 模式下用 u 标志逐码点匹配，length 用 Array.from 换算以免中文/emoji 偏移错位。
 */
export function findInDoc(doc: PmNode, query: string, options: FindOptions): FindMatch[] {
  const trimmed = query.trim()
  if (!trimmed) return []
  const re = buildRegExp(trimmed, options)
  if (!re) return []

  const matches: FindMatch[] = []
  const segments = mergeAdjacent(collectSegments(doc))
  for (const segment of segments) {
    const haystack = options.mode === 'regex' || options.matchCase ? segment.text : segment.text.toLocaleLowerCase()
    const needle = options.mode === 'regex' || options.matchCase ? trimmed : trimmed.toLocaleLowerCase()
    // 字面模式下直接用 indexOf 更快；正则用 matchAll
    if (options.mode === 'literal') {
      if (!needle) continue
      let index = haystack.indexOf(needle)
      while (index !== -1) {
        const length = Array.from(needle).length
        const from = segment.from + Array.from(haystack.slice(0, index)).length
        const to = from + length
        matches.push({
          from,
          to,
          text: segment.text.slice(index, index + needle.length),
          blockText: segment.blockText,
          offset: segment.offset + index,
          nodeFrom: segment.from,
          nodeTo: segment.to,
        })
        index = haystack.indexOf(needle, index + needle.length)
      }
    } else {
      for (const match of haystack.matchAll(re)) {
        const index = match.index ?? 0
        const from = segment.from + Array.from(haystack.slice(0, index)).length
        const to = from + Array.from(match[0]).length
        matches.push({
          from,
          to,
          text: match[0],
          blockText: segment.blockText,
          offset: segment.offset + index,
          nodeFrom: segment.from,
          nodeTo: segment.to,
        })
      }
    }
  }
  return matches.sort((a, b) => a.from - b.from)
}

/** 判断正则是否合法（面板里实时提示，避免输入过程中抛错） */
export function isValidPattern(query: string, options: FindOptions): boolean {
  if (options.mode !== 'regex' || !query) return true
  try {
    new RegExp(query, options.matchCase ? 'gu' : 'giu')
    return true
  } catch {
    return false
  }
}

/** 全字判断的兜底：字面匹配时检查命中两侧字符 */
export function hasWordBoundary(text: string, index: number, length: number): boolean {
  return !isWordChar(text[index - 1]) && !isWordChar(text[index + length])
}
