import type { DeckSpec } from './deckTemplates'
import type { MediaOptions } from './slideMedia'

export const defaultMedia = (): MediaOptions => ({
  svg: true, gallery: false, web: false, generate: false, density: 'medium',
})

/** 保留图表和数据页的完整画布。适中模式在相邻正文中穿插图文和纯文字。 */
export function visualPages(spec: DeckSpec, options: MediaOptions): number[] {
  if (!options.svg && !options.generate && !options.gallery && !options.web) return []
  const result: number[] = []
  let content = 0
  for (const [index, page] of spec.pages.entries()) {
    if (page.kind === 'cover') result.push(index)
    if (page.kind === 'closing' && options.density === 'high') result.push(index)
    if (page.kind !== 'content') continue
    const length = page.points?.join('').length ?? 0
    if (length > 180) continue
    if (options.density === 'high' || (options.density === 'medium' && content % 2 === 0)
      || (options.density === 'low' && !result.length)) result.push(index)
    content++
  }
  return result
}

export interface ImageRequest {
  op: 'add' | 'replace' | 'delete'
  index: number | null
  imageIndex?: number
  side?: 'left' | 'right'
  query: string
}

export type EditImage = (request: ImageRequest & {
  load: (title: string) => Promise<{ src: string; credit: string } | null>
}) => Promise<void>

const digits = '零一二三四五六七八九'
function ordinal(value: string) {
  if (/^\d+$/.test(value)) return Number(value)
  const [tens, ones] = value.replace('两', '二').split('十')
  if (ones === undefined) return digits.indexOf(tens)
  return (tens ? digits.indexOf(tens) : 1) * 10 + digits.indexOf(ones)
}

/** 仅解析单页图片指令。最终修改需在卡片中确认，避免把提问直接当作删除。 */
export function imageRequest(text: string): ImageRequest | null {
  if (/不要|别删|不用|不需要|禁止|[？?]|能否|如何|怎么|整套|所有页|每一?页/.test(text)) return null
  if (!/图[片像]|插画|照片|配图|张.*图|张.*照|生图|示意图|插图|张.*风景|张.*海报|加一张|插一张/.test(text)) return null
  const op = /删除|移除|删掉|去掉/.test(text) ? 'delete'
    : /替换|更换|换成|换一张|换掉/.test(text) ? 'replace'
      : /插入|插一张|增加|添加|配图|加|放|配一|生图|画一/.test(text) ? 'add' : null
  if (!op || /(?:一份|一套|整份).*(?:ppt|演示|汇报|课件)/i.test(text)) return null
  const pages = [...text.matchAll(/第?\s*([0-9一二三四五六七八九十两]+)\s*页/g)]
  if (pages.length > 1) return null
  const target = text.match(/第\s*([0-9一二三四五六七八九十两]+)\s*张/)
  const query = text.replace(/^.*(?:替换为|换成|改成|图片为|图片改为)/, '').replace(/第?\s*[0-9一二三四五六七八九十两]+\s*页|当前页|这一页|本页|第\s*[0-9一二三四五六七八九十两]+\s*张/g, '')
    .replace(/^(?:请|给|帮我|在|为|把|从|的|左侧|右侧|左边|右边|插入|插|增加|添加|配图|加|放|配|一张|更换|替换|换成|图片|用|联网|图库|搜索|\s)+/, '')
    .replace(/的?(?:图片|照片|插画|配图|图)[。！!]*$/, '').trim()
  return {
    op, query, index: pages.length ? ordinal(pages[0][1]) - 1 : null,
    imageIndex: target ? ordinal(target[1]) - 1 : undefined,
    side: /左侧|左边|左上|左下/.test(text) ? 'left' : /右侧|右边|右上|右下/.test(text) ? 'right' : undefined,
  }
}
