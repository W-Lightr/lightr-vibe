import JSZip from 'jszip'
import type { SlidePage, SlideShapeElement } from '../types/office'
import { createId } from '../utils/id'

export interface ImportedSlides {
  slides: SlidePage[]
  skipped: string[]
}

// SlideEditor 的逻辑坐标，与窗口缩放无关。
const WIDTH = 960
const HEIGHT = 540
const EMU_PER_PT = 12700

function page(index: number): SlidePage {
  return { id: createId('slide'), title: '幻灯片 ' + (index + 1), elements: [], background: '#ffffff' }
}

function children(parent: Element | undefined, name: string) {
  return Array.from(parent?.children ?? []).filter(node => node.localName === name)
}

function child(parent: Element | undefined, name: string): Element | undefined {
  return children(parent, name)[0]
}

function first(parent: Element | undefined, name: string) {
  return parent?.getElementsByTagNameNS('*', name).item(0) ?? undefined
}

function textOf(body: Element | undefined) {
  return children(body, 'p').map(p =>
    Array.from(p.getElementsByTagNameNS('*', '*')).map(node =>
      node.localName === 't' ? node.textContent : node.localName === 'br' ? '\n' : '',
    ).join(''),
  ).join('\n').trim()
}

function rgb(parent: Element | undefined) {
  const color = child(child(parent, 'solidFill'), 'srgbClr')?.getAttribute('val')
  return color && /^[0-9a-f]{6}$/i.test(color) ? '#' + color : undefined
}

async function xml(zip: JSZip, path: string) {
  const entry = zip.file(path)
  if (!entry) throw new Error('演示文件缺少 ' + path)
  const source = await entry.async('string')
  if (/<!DOCTYPE/i.test(source)) throw new Error('不支持带 DTD 的演示 XML')
  const doc = new DOMParser().parseFromString(source, 'application/xml')
  if (doc.querySelector('parsererror')) throw new Error('演示 XML 格式错误：' + path)
  return doc.documentElement
}

async function relationships(zip: JSZip, path: string) {
  const targets = new Map<string, string>()
  const rels = path.replace(/([^/]+)$/, '_rels/$1.rels')
  if (!zip.file(rels)) return targets
  for (const rel of children(await xml(zip, rels), 'Relationship')) {
    const target = rel.getAttribute('Target')
    const id = rel.getAttribute('Id')
    if (!target || !id || rel.getAttribute('TargetMode') === 'External') continue
    // 只解析包内路径；绝不加载外部媒体。
    const url = new URL(target, 'https://package.invalid/' + path)
    if (url.origin === 'https://package.invalid') targets.set(id, decodeURIComponent(url.pathname.slice(1)))
  }
  return targets
}

interface Transform { x: number; y: number; sx: number; sy: number }

function position(xfrm: Element | undefined, transform: Transform, index: number) {
  const off = child(xfrm, 'off')
  const ext = child(xfrm, 'ext')
  if (!off || !ext) return { x: 48, y: 32 + index * 64, width: 864, height: 56 }
  return {
    x: transform.x + Number(off.getAttribute('x')) * transform.sx,
    y: transform.y + Number(off.getAttribute('y')) * transform.sy,
    width: Math.max(1, Number(ext.getAttribute('cx')) * transform.sx),
    height: Math.max(1, Number(ext.getAttribute('cy')) * transform.sy),
  }
}

const shapes = new Map<string, SlideShapeElement['kind']>([
  ['rect', 'rect'], ['roundRect', 'roundRect'], ['ellipse', 'ellipse'], ['line', 'line'],
])

export async function importSlides(file: Blob): Promise<ImportedSlides> {
  const zip = await JSZip.loadAsync(file)
  const path = 'ppt/presentation.xml'
  const presentation = await xml(zip, path)
  const links = await relationships(zip, path)
  const size = child(presentation, 'sldSz')
  const sx = WIDTH / (Number(size?.getAttribute('cx')) || 12192000)
  const sy = HEIGHT / (Number(size?.getAttribute('cy')) || 6858000)
  const skipped = new Set<string>()
  const slides: SlidePage[] = []
  if (Math.abs(sx / sy - 1) > 0.01) skipped.add('非 16:9 页面按画布比例适配')
  if (zip.file('ppt/vbaProject.bin')) skipped.add('宏')
  if (zip.file('ppt/slideMasters/slideMaster1.xml')) skipped.add('母版与主题样式简化')
  // 按演示文稿中的关系 ID 取页，不能依赖 ZIP 项顺序或 slideN 编号。
  for (const ref of children(child(presentation, 'sldIdLst'), 'sldId')) {
    const id = Array.from(ref.attributes).find(attr => attr.localName === 'id' && attr.namespaceURI)?.value
    const part = links.get(id ?? '')
    if (!part) throw new Error('无法解析第 ' + (slides.length + 1) + ' 页的引用')
    const root = await xml(zip, part)
    const rels = await relationships(zip, part)
    const slide = page(slides.length)
    const canvas = child(root, 'cSld')
    slide.background = rgb(child(child(canvas, 'bg'), 'bgPr')) ?? '#ffffff'
    const tree = child(canvas, 'spTree')
    if (!tree) throw new Error('幻灯片缺少绘图内容：' + part)
    if (child(root, 'timing') || child(root, 'transition')) skipped.add('动画和切换')
    const order: string[] = []
    const readTree = async (group: Element, transform: Transform): Promise<void> => {
      for (const node of Array.from(group.children)) {
        const type = node.localName
        if (type === 'nvGrpSpPr' || type === 'grpSpPr') continue
        const props = child(node, type === 'grpSp' ? 'grpSpPr' : 'spPr')
        const xfrm = child(props, 'xfrm') ?? child(node, 'xfrm')
        const box = position(xfrm, transform, slide.elements.length)
        if (!xfrm) skipped.add('占位符布局简化')
        if (xfrm?.hasAttribute('rot')) skipped.add('旋转')
        if (type === 'grpSp') {
          const origin = child(xfrm, 'chOff')
          const extent = child(xfrm, 'chExt')
          const scaleX = box.width / Number(extent?.getAttribute('cx'))
          const scaleY = box.height / Number(extent?.getAttribute('cy'))
          await readTree(node, origin && Number.isFinite(scaleX) && Number.isFinite(scaleY) ? {
            x: box.x - Number(origin.getAttribute('x')) * scaleX,
            y: box.y - Number(origin.getAttribute('y')) * scaleY,
            sx: scaleX, sy: scaleY,
          } : transform)
          continue
        }
        if (type === 'pic') {
          const embed = Array.from(first(node, 'blip')?.attributes ?? []).find(a => a.localName === 'embed')
          const target = rels.get(embed?.value ?? '')
          const ext = target?.split('.').pop()?.toLowerCase()
          const image = target && zip.file(target)
          if (!image || !ext || !['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp'].includes(ext)) {
            skipped.add('外部或不支持的图片')
            continue
          }
          const src = 'data:image/' + (ext === 'jpg' ? 'jpeg' : ext) + ';base64,' + await image.async('base64')
          const id = createId('slide-image')
          order.push(id)
          ;(slide.images ??= []).push({ id, src, ...box })
          continue
        }
        const table = first(node, 'tbl')
        if (table) {
          const cells = children(table, 'tr').map(row => children(row, 'tc').map(cell => textOf(child(cell, 'txBody'))))
          const cols = cells.reduce((count, row) => Math.max(count, row.length), 0)
          if (cols) {
            for (const row of cells) while (row.length < cols) row.push('')
            const id = createId('slide-table')
            order.push(id)
            ;(slide.tables ??= []).push({ id, ...box, cells, cols, rows: cells.length, header: child(table, 'tblPr')?.getAttribute('firstRow') === '1' })
          }
          continue
        }
        const body = child(node, 'txBody')
        const text = textOf(body)
        const preset = child(props, 'prstGeom')?.getAttribute('prst')
        const kind = type === 'cxnSp' ? 'line' : shapes.get(preset ?? '')
        const fill = rgb(props)
        const stroke = rgb(child(props, 'ln'))
        if (kind && (fill || stroke || !text)) {
          const id = createId('slide-shape')
          order.push(id)
          ;(slide.shapes ??= []).push({ id, ...box, kind, fill: fill ?? '#ffffff', stroke: stroke ?? (fill ? undefined : '#64748b') })
        } else if (!text) skipped.add('图表、媒体或复杂形状')
        if (!text) continue
        const run = first(body, 'rPr') ?? first(body, 'defRPr')
        const align = first(body, 'pPr')?.getAttribute('algn')
        const title = ['title', 'ctrTitle'].includes(first(node, 'ph')?.getAttribute('type') ?? '')
        const pt = Number(run?.getAttribute('sz')) / 100
        if (title || !slide.elements.length) slide.title = text.split('\n')[0].slice(0, 100)
        slide.elements.push({
          id: createId('slide-text'), x: box.x, y: box.y, width: box.width, text,
          fontSize: pt > 0 ? Math.max(1, Math.round(pt * sy * EMU_PER_PT)) : title ? 36 : 20,
          fontFamily: child(run, 'latin')?.getAttribute('typeface') || undefined,
          fill: rgb(run) ?? '#171717',
          bold: run?.getAttribute('b') === '1', italic: run?.getAttribute('i') === '1',
          underline: run?.getAttribute('u') === 'sng',
          align: align === 'ctr' ? 'center' : align === 'r' ? 'right' : 'left',
        })
      }
    }
    await readTree(tree, { x: 0, y: 0, sx, sy })
    slide.layerOrder = order
    const notes = Array.from(rels.values()).find(p => p.startsWith('ppt/notesSlides/'))
    if (notes && zip.file(notes)) {
      const noteTree = first(await xml(zip, notes), 'spTree')
      slide.notes = children(noteTree, 'sp').filter(sp => first(sp, 'ph')?.getAttribute('type') === 'body')
        .map(sp => textOf(child(sp, 'txBody'))).join('\n')
    }
    slides.push(slide)
  }
  if (!slides.length) throw new Error('演示文件中没有可导入的幻灯片')
  return { slides, skipped: Array.from(skipped) }
}

export function slidesFromText(text: string): ImportedSlides {
  const slides: SlidePage[] = []
  const chunks = text.replace(/\r/g, '').split(/\n(?=#{1,2} )|\f|\n---+\n/)
  for (const chunk of chunks) {
    const lines = chunk.trim().replace(/^#{1,6}\s+/gm, '').split('\n')
      .flatMap(line => line.match(/.{1,42}/gu) ?? [''])
    while (lines.length) {
      const section = lines.splice(0, 14).join('\n').trim()
      if (!section) continue
      const slide = page(slides.length)
      slide.title = section.split('\n')[0]
      slide.elements.push({ id: createId('slide-text'), x: 48, y: 40, width: 864, text: section, fill: '#171717', fontSize: 18 })
      slides.push(slide)
    }
  }
  if (!slides.length) throw new Error('未提取到演示文稿文字')
  return { slides, skipped: ['仅导入文字，原始版式、图片与动画未保留'] }
}
