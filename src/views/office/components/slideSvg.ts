// 受限 SVG 解析、安全校验与原生 SlidePage 对象转换。
// 纯 TypeScript 实现（不依赖 DOMParser），浏览器与 Node 测试共用同一套安全边界：
// - 拒绝脚本、事件属性、外部链接、DOCTYPE/ENTITY、foreignObject、mask、style、动画与外链 paint。
// - 图片只绑定内部 asset key（bindings.assets），图表/表格只绑定结构化数据并输出原生对象。
// - 复杂路径/滤镜无法原生表达时仅局部栅格化（或原生近似），并写入可见可回退的 fallbacks。
import type {
  SlideChartElement,
  SlideFallbackRecord,
  SlideImageElement,
  SlidePage,
  SlideShapeElement,
  SlideSmartArtElement,
  SlideTableElement,
  SlideTextElement,
} from '../../../types/office'

export const SVG_LIMITS = {
  maxChars: 262_144,
  maxNodes: 800,
  maxDepth: 24,
  maxCoord: 50_000,
  maxRasterPerPage: 10,
  maxFallbackSourceChars: 6_000,
} as const

const FORBIDDEN_TAGS = new Set([
  'script', 'foreignobject', 'iframe', 'object', 'embed', 'link', 'meta', 'style',
  'audio', 'video', 'canvas', 'form', 'input', 'button', 'textarea', 'select', 'a',
  'animate', 'animatemotion', 'animatetransform', 'set', 'discard', 'mpath',
  'handler', 'listener', 'cursor', 'font', 'font-face', 'glyph', 'missing-glyph',
  'hkern', 'vkern', 'color-profile', 'altglyph', 'altglyphdef', 'altglyphitem',
  'tref', 'textpath', 'use', 'symbol', 'switch', 'mask', 'marker', 'view',
])

const SKIP_TAGS = new Set(['defs', 'metadata', 'title', 'desc', 'lineargradient', 'radialgradient', 'stop'])
const CONTAINER_TAGS = new Set(['svg', 'g'])
const ALLOWED_TAGS = new Set([
  ...CONTAINER_TAGS, ...SKIP_TAGS,
  'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path', 'text', 'tspan', 'image',
])

const SAFE_STYLE_PROPS = new Set([
  'fill', 'stroke', 'stroke-width', 'opacity', 'fill-opacity', 'stroke-opacity',
  'font-size', 'font-family', 'font-weight', 'font-style', 'text-decoration', 'text-anchor',
])

const URL_FORBIDDEN_ATTRS = new Set([
  'src', 'srcset', 'formaction', 'action', 'poster', 'data', 'ping', 'background',
])

/** ppt-master 原型图槽位里的 68 字节 1×1 占位像素（永不写入成稿）。 */
export const TEMPLATE_PLACEHOLDER_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const NAMED_COLORS: Record<string, string> = {
  black: '#000000', white: '#ffffff', red: '#ef4444', blue: '#3b82f6', green: '#22c55e',
  gray: '#6b7280', grey: '#6b7280', slategray: '#64748b', lightgray: '#d1d5db', darkgray: '#374151',
  navy: '#0f172a', gold: '#eab308', orange: '#f97316', purple: '#8b5cf6', teal: '#14b8a6',
  silver: '#c0c0c0', maroon: '#7f1d1d', olive: '#4d7c0f', lime: '#84cc16', aqua: '#06b6d4',
  coral: '#fb7185', tomato: '#ef4444', crimson: '#dc2626', indigo: '#4f46e5', violet: '#8b5cf6',
  brown: '#78350f', pink: '#ec4899', beige: '#f5f5dc', ivory: '#fffff0', transparent: 'transparent',
}

export interface SvgNode {
  tag: string
  attrs: Record<string, string>
  children: SvgNode[]
  text: string
  raw: string
}

/** 2D 仿射矩阵 [a, b, c, d, e, f]：x' = a*x + c*y + e, y' = b*x + d*y + f */
export type Matrix = [number, number, number, number, number, number]

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

function multiplyMatrix(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ]
}

function applyMatrix(m: Matrix, x: number, y: number): { x: number; y: number } {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] }
}

function matrixScale(m: Matrix): number {
  return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1
}

export interface GradientStop {
  color: string
  opacity: number
  offset: number
}

export interface SvgParseResult {
  root: SvgNode
  gradients: Record<string, GradientStop[]>
  viewBox: [number, number, number, number]
}

function fail(message: string): never {
  throw new Error(`SVG 校验失败：${message}`)
}

function isValidCodePoint(code: number): boolean {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
}

/** 仅解码 XML 五个预定义实体与数字字符引用；拒绝 &nbsp; 等命名实体和自定义实体。 */
export function decodeXmlEntities(text: string): string {
  if (!text.includes('&')) return text
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);|&[^;\s]{1,32}/g, (full, body: string | undefined) => {
    if (body === undefined) fail(`非法或未转义的实体引用 ${full.slice(0, 16)}`)
    if (body === 'amp') return '&'
    if (body === 'lt') return '<'
    if (body === 'gt') return '>'
    if (body === 'quot') return '"'
    if (body === 'apos') return "'"
    const code = body.startsWith('#x')
      ? parseInt(body.slice(2), 16)
      : parseInt(body.slice(1), 10)
    if (!isValidCodePoint(code)) fail(`非法字符引用 ${body}`)
    return String.fromCodePoint(code)
  })
}

export function escapeXmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function parseStrictNumber(raw: string | undefined, label: string, fallback?: number): number {
  if (raw === undefined || raw.trim() === '') {
    if (fallback !== undefined) return fallback
    fail(`缺少数值属性 ${label}`)
  }
  const value = raw.trim()
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d{1,3})?$/i.test(value)) fail(`${label} 不是有限数值`)
  const num = Number(value)
  if (!Number.isFinite(num) || Math.abs(num) > SVG_LIMITS.maxCoord) fail(`${label} 数值越界`)
  return num
}

function parseOpacity(raw: string | undefined, fallback = 1): number {
  if (raw === undefined) return fallback
  const num = Number(raw.trim())
  if (!Number.isFinite(num)) fail('opacity 非法')
  return Math.min(1, Math.max(0, num))
}

export interface NormalizedColor {
  color: string
  alpha: number
  isNone: boolean
}

function expandHex(hex: string): string {
  if (hex.length === 3 || hex.length === 4) {
    return hex.split('').map(ch => ch + ch).join('')
  }
  return hex
}

/** 解析安全颜色：#RRGGBB / #RGB / rgb() / 少量命名色 / none / local url(#id)。拒绝外链与脚本协议。 */
export function normalizeColor(raw: string | undefined, gradients?: Record<string, GradientStop[]>): NormalizedColor | null {
  if (raw === undefined) return null
  const value = raw.trim().toLowerCase()
  if (!value) return null
  if (value === 'none' || value === 'transparent') return { color: 'transparent', alpha: 0, isNone: true }
  if (value === 'currentcolor') return { color: '#1e293b', alpha: 1, isNone: false }
  const urlMatch = value.match(/^url\(\s*#([a-zA-Z0-9_-]+)\s*\)$/)
  if (urlMatch) {
    const stops = gradients?.[urlMatch[1]]
    if (!stops || !stops.length) return { color: '#0f172a', alpha: 0.72, isNone: false }
    // 蒙版渐变换算为平均视觉权重最高的纯色半透明蒙版（原生可编辑矩形）。
    const weighted = stops.filter(s => s.opacity > 0.05)
    const pick = weighted.length ? weighted.reduce((a, b) => (b.opacity >= a.opacity ? b : a)) : stops[0]
    const avgOpacity = stops.reduce((sum, s) => sum + s.opacity, 0) / stops.length
    return { color: pick.color, alpha: Math.max(avgOpacity, Math.min(0.86, pick.opacity * 0.9)), isNone: false }
  }
  if (/^url\(/.test(value)) fail('不允许外部或非本地渐变 paint 引用')
  if (value.startsWith('#')) {
    const hex = expandHex(value.slice(1))
    if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/.test(hex)) fail(`颜色格式非法 ${raw}`)
    const alpha = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1
    return { color: `#${hex.slice(0, 6).toUpperCase()}`, alpha, isNone: false }
  }
  const rgb = value.match(/^rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+)\s*)?\)$/)
  if (rgb) {
    const channels = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])]
    if (channels.some(c => !Number.isFinite(c) || c < 0 || c > 255)) fail('rgb 颜色分量越界')
    const alpha = rgb[4] !== undefined ? Math.min(1, Math.max(0, Number(rgb[4]))) : 1
    const hex = channels.map(c => Math.round(c).toString(16).padStart(2, '0')).join('')
    return { color: `#${hex.toUpperCase()}`, alpha, isNone: false }
  }
  const named = NAMED_COLORS[value]
  if (named) {
    return named === 'transparent'
      ? { color: 'transparent', alpha: 0, isNone: true }
      : { color: named.toUpperCase(), alpha: 1, isNone: false }
  }
  fail(`不支持的颜色值 ${raw.slice(0, 24)}`)
}

function parseTransform(raw: string | undefined): Matrix {
  if (!raw || !raw.trim()) return IDENTITY
  if (/url\s*\(|javascript:/i.test(raw)) fail('transform 含非法引用')
  const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g
  let matrix: Matrix = IDENTITY
  let consumed = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(raw))) {
    if (raw.slice(consumed, match.index).trim()) fail('transform 语法非法')
    consumed = re.lastIndex
    const name = match[1].toLowerCase()
    const args = match[2].split(/[\s,]+/).filter(Boolean).map(v => parseStrictNumber(v, 'transform'))
    let next: Matrix
    if (name === 'translate' && (args.length === 1 || args.length === 2)) {
      next = [1, 0, 0, 1, args[0], args[1] ?? 0]
    } else if (name === 'scale' && (args.length === 1 || args.length === 2)) {
      next = [args[0], 0, 0, args[1] ?? args[0], 0, 0]
    } else if (name === 'rotate' && (args.length === 1 || args.length === 3)) {
      const rad = (args[0] * Math.PI) / 180
      const c = Math.cos(rad)
      const s = Math.sin(rad)
      const rot: Matrix = [c, s, -s, c, 0, 0]
      if (args.length === 3) {
        const toOrigin: Matrix = [1, 0, 0, 1, -args[1], -args[2]]
        const back: Matrix = [1, 0, 0, 1, args[1], args[2]]
        next = multiplyMatrix(multiplyMatrix(back, rot), toOrigin)
      } else next = rot
    } else if (name === 'matrix' && args.length === 6) {
      next = [args[0], args[1], args[2], args[3], args[4], args[5]]
    } else {
      fail(`不支持的 transform：${name}`)
    }
    matrix = multiplyMatrix(matrix, next)
  }
  if (raw.slice(consumed).trim()) fail('transform 含未闭合或未知指令')
  return matrix
}

function mergeStyleAttrs(attrs: Record<string, string>): Record<string, string> {
  const merged: Record<string, string> = { ...attrs }
  const style = attrs.style
  if (style !== undefined) {
    if (/url\s*\(\s*(?!#)/i.test(style) || /expression\s*\(|@import|javascript:/i.test(style)) {
      fail('内联 style 含外部或危险表达式')
    }
    for (const decl of style.split(';')) {
      if (!decl.trim()) continue
      const idx = decl.indexOf(':')
      if (idx <= 0) fail('内联 style 声明格式错误')
      const prop = decl.slice(0, idx).trim().toLowerCase()
      const val = decl.slice(idx + 1).trim()
      if (!SAFE_STYLE_PROPS.has(prop)) fail(`内联 style 不允许属性 ${prop}`)
      if (val.includes('!important')) fail('内联 style 不允许 !important')
      merged[prop] = val
    }
    delete merged.style
  }
  return merged
}

const CAMEL_CASE_ATTRS: Record<string, string> = {
  viewbox: 'viewBox',
  preserveaspectratio: 'preserveAspectRatio',
}

function validateAttributes(tag: string, rawAttrs: Record<string, string>, insidePictureSlot = false): Record<string, string> {
  const merged = mergeStyleAttrs(rawAttrs)
  const attrs: Record<string, string> = {}
  for (const [rawKey, value] of Object.entries(merged)) {
    const canonical = CAMEL_CASE_ATTRS[rawKey.toLowerCase()] ?? rawKey.toLowerCase()
    if (rawKey !== canonical) fail(`属性名需使用标准拼写：${rawKey}`)
    attrs[canonical] = value
  }
  for (const [k, value] of Object.entries(attrs)) {
    if (k.startsWith('on')) fail(`禁止事件属性 ${k}`)
    if (k === 'preserveAspectRatio' && !/^[a-zA-Z\s]+$/.test(value)) fail('preserveAspectRatio 值非法')
    if (k.includes(':')) {
      if (k === 'xml:space') continue
      fail(`禁止命名空间或外部引用属性 ${k}`)
    }
    if (URL_FORBIDDEN_ATTRS.has(k)) fail(`禁止属性 ${k}`)
    if (k === 'class') fail('不使用 class/CSS 选择器，请写直接属性')
    if (k === 'mask' || k === 'marker-start' || k === 'marker-end' || k === 'marker-mid') {
      fail(`不支持属性 ${k}`)
    }
    if (k === 'filter' || k === 'clip-path') {
      if (/url\(\s*['"]?\s*(?!#)/i.test(value)) fail(`${k} 不允许外部引用`)
      continue
    }
    if (k === 'text-anchor' && tag === 'tspan') fail('text-anchor 不允许写在 tspan 上')
    if (k === 'text-anchor' && !['start', 'middle', 'end'].includes(value)) fail('text-anchor 取值非法')
    if ((k === 'fill' || k === 'stroke') && value.includes('url(') && !/^url\(\s*#[a-zA-Z0-9_-]+\s*\)$/.test(value.trim())) {
      fail(`${k} 只允许纯色或本地 url(#id) 渐变引用，禁止外部 paint`)
    }
    if ((k === 'fill' || k === 'stroke' || k === 'stop-color') && !/^url\(/.test(value.trim())) {
      normalizeColor(value)
    }
    if (value.length > 24_000) fail(`属性 ${k} 内容过长`)
    if (k === 'href') {
      if (tag !== 'image') fail(`只有 image 可带内部素材 href，${tag} 不允许`)
      if (!/^asset:[a-zA-Z0-9_-]{1,64}$/.test(value) && !/^#[a-zA-Z0-9_-]{1,64}$/.test(value) &&
          !(insidePictureSlot && value === TEMPLATE_PLACEHOLDER_DATA_URI)) {
        fail('image.href 只允许 asset:<内部ID> 或 #<内部ID>，禁止外链与内嵌任意数据')
      }
    }
    if (k === 'data-asset' && !/^[a-zA-Z0-9_-]{1,64}$/.test(value)) fail('data-asset 标识非法')
    if (k === 'd' && tag === 'path') {
      const leftover = value
        .replace(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g, '')
        .replace(/[\s,]/g, '')
      if (!leftover || !/^[MmLlHhVvCcSsQqTtAaZz]+$/.test(leftover)) fail('path.d 包含未知指令或语法字符')
    }
    if ((k === 'points' && (tag === 'polygon' || tag === 'polyline'))) {
      if (!/^[\s\d.,eE+-]+$/.test(value)) fail('points 含非法字符')
      const nums = value.trim().split(/[\s,]+/).filter(Boolean)
      if (nums.length % 2 !== 0) fail('points 坐标必须成对出现')
      nums.forEach(n => parseStrictNumber(n, 'points'))
    }
    if (k === 'data-pptx-bounds') {
      const parts = value.trim().split(/[\s,]+/).map(n => parseStrictNumber(n, 'data-pptx-bounds'))
      if (parts.length !== 4 || parts[2] < 0 || parts[3] < 0) fail('data-pptx-bounds 需为 x y w h 四个非负数值')
    }
    if (['width', 'height', 'r', 'rx', 'ry', 'stroke-width', 'font-size'].includes(k)) {
      if (parseStrictNumber(value, k) < 0) fail(`${k} 不能为负数`)
    } else if (['x', 'y', 'cx', 'cy', 'x1', 'y1', 'x2', 'y2'].includes(k)) {
      parseStrictNumber(value, k)
    }
    if (k === 'font-size' && /px$|pt$|em$/i.test(value)) fail('font-size 使用无单位数值')
  }
  return attrs
}

function parseOpenTag(source: string, start: number): { name: string; attrs: Record<string, string>; selfClose: boolean; end: number } {
  let i = start + 1
  const nameStart = i
  while (i < source.length && /[a-zA-Z0-9:-]/.test(source[i])) i++
  const name = source.slice(nameStart, i)
  if (!/^[a-zA-Z][a-zA-Z0-9-]*$/.test(name)) fail(`非法标签名 ${name || '(空)'}`)
  const attrs: Record<string, string> = {}
  let selfClose = false
  while (i < source.length) {
    while (i < source.length && /\s/.test(source[i])) i++
    if (source[i] === '>') return { name: name.toLowerCase(), attrs, selfClose, end: i + 1 }
    if (source[i] === '/' && source[i + 1] === '>') {
      selfClose = true
      return { name: name.toLowerCase(), attrs, selfClose, end: i + 2 }
    }
    const attrStart = i
    while (i < source.length && /[^\s=/>]/.test(source[i])) i++
    const key = source.slice(attrStart, i)
    if (!key) fail(`标签 <${name}> 属性解析失败`)
    if (Object.prototype.hasOwnProperty.call(attrs, key)) fail(`属性重复 ${key}`)
    while (i < source.length && /\s/.test(source[i])) i++
    if (source[i] !== '=') fail(`属性 ${key} 缺少 =`)
    i++
    while (i < source.length && /\s/.test(source[i])) i++
    const quote = source[i]
    if (quote !== '"' && quote !== "'") fail(`属性 ${key} 必须用引号包裹`)
    i++
    const valStart = i
    while (i < source.length && source[i] !== quote) i++
    if (i >= source.length) fail(`属性 ${key} 引号未闭合`)
    const rawVal = source.slice(valStart, i)
    if (rawVal.includes('<') || rawVal.includes('`')) fail(`属性 ${key} 含非法字符`)
    attrs[key] = decodeXmlEntities(rawVal)
    i++
  }
  fail('标签未闭合')
}

/**
 * 解析受限 SVG 为受控语法树。遇到脚本、事件、DOCTYPE/实体、外部引用或超限时直接抛错，
 * 调用方必须捕获并保留原文稿，绝不能把原始字符串塞进 DOM。
 */
export function parseConstrainedSvg(source: string): SvgParseResult {
  if (typeof source !== 'string' || !source.trim()) fail('SVG 内容为空')
  if (source.length > SVG_LIMITS.maxChars) fail('SVG 超过大小上限')
  if (/<!DOCTYPE|<!ENTITY|<!\[CDATA\[/i.test(source)) fail('禁止 DTD、ENTITY 或 CDATA')
  if (/<\?(?!xml\b)/i.test(source)) fail('禁止处理指令')

  const cleaned = source
    .replace(/<\?xml[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
  if (cleaned.includes('<?')) fail('禁止非法处理指令')

  const rootHolder: SvgNode = { tag: '#document', attrs: {}, children: [], text: '', raw: '' }
  const stack: { node: SvgNode; start: number }[] = [{ node: rootHolder, start: 0 }]
  const gradients: Record<string, GradientStop[]> = {}
  let nodeCount = 0
  let i = 0

  const addText = (rawText: string) => {
    if (!rawText) return
    if (rawText.includes('&')) {
      // 先扫描是否存在裸 &（非合法实体），decodeXmlEntities 对 &foo; 会抛错，但对末尾裸 & 需额外检查
      if (/&(?!(?:#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);)/i.test(rawText)) fail('含未转义的 & 字符')
    }
    const decoded = decodeXmlEntities(rawText)
    const topEntry = stack[stack.length - 1]
    if (!topEntry) fail('标签栈为空')
    topEntry.node.text += decoded
  }

  while (i < cleaned.length) {
    const lt = cleaned.indexOf('<', i)
    if (lt < 0) {
      addText(cleaned.slice(i))
      break
    }
    if (lt > i) addText(cleaned.slice(i, lt))
    if (cleaned.startsWith('</', lt)) {
      const close = cleaned.indexOf('>', lt + 2)
      if (close < 0) fail('闭合标签缺少 >')
      const name = cleaned.slice(lt + 2, close).trim().toLowerCase()
      if (!/^[a-zA-Z][a-zA-Z0-9-]*$/.test(name)) fail(`非法闭合标签 ${name}`)
      if (stack.length <= 1 || stack[stack.length - 1].node.tag !== name) {
        fail(`闭合标签 </${name}> 与打开标签不匹配`)
      }
      const entry = stack.pop()
      if (!entry) fail('闭合标签栈异常')
      entry.node.raw = cleaned.slice(entry.start, close + 1).slice(0, SVG_LIMITS.maxFallbackSourceChars * 2)
      i = close + 1
      continue
    }
    const open = parseOpenTag(cleaned, lt)
    i = open.end
    if (!ALLOWED_TAGS.has(open.name) || FORBIDDEN_TAGS.has(open.name)) {
      fail(`禁止标签 <${open.name}>`)
    }
    nodeCount += 1
    if (nodeCount > SVG_LIMITS.maxNodes) fail(`元素数量超过上限 ${SVG_LIMITS.maxNodes}`)
    if (stack.length - 1 >= SVG_LIMITS.maxDepth) fail('SVG 嵌套深度超限')
    const parent = stack[stack.length - 1].node
    if (parent.tag === 'svg' && open.name === 'g' && open.attrs.transform) {
      // 根级 g transform 允许（坐标会归一），仅根 svg 禁止 transform。
    }
    const inPictureSlot = open.attrs['data-pptx-placeholder'] === 'picture' ||
      stack.some(entry => entry.node.attrs['data-pptx-placeholder'] === 'picture')
    const attrs = validateAttributes(open.name, open.attrs, inPictureSlot)
    if (open.name === 'svg' && attrs.transform) fail('根 svg 不允许 transform')
    const node: SvgNode = { tag: open.name, attrs, children: [], text: '', raw: cleaned.slice(lt, open.end) }
    parent.children.push(node)
    if (open.name === 'lineargradient' || open.name === 'radialgradient') {
      const id = attrs.id
      if (!id || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)) fail('渐变 id 非法')
      gradients[id] = []
    }
    if (open.name === 'stop') {
      // 找到所属渐变并登记 stop
      for (let depth = stack.length - 2; depth >= 0; depth--) {
        const anc = stack[depth].node
        if (anc.tag === 'lineargradient' || anc.tag === 'radialgradient') {
          const color = normalizeColor(attrs['stop-color'] ?? '#000000')
          const offRaw = attrs.offset ?? '0'
          const offset = offRaw.endsWith('%') ? parseStrictNumber(offRaw.slice(0, -1), 'offset') / 100 : parseStrictNumber(offRaw, 'offset')
          const opacity = parseOpacity(attrs['stop-opacity'], 1) * (color?.alpha ?? 1)
          gradients[anc.attrs.id]?.push({ color: color?.color ?? '#000000', opacity, offset })
          break
        }
        if (anc.tag === 'defs' || anc.tag === 'svg') break
      }
    }
    if (!open.selfClose) stack.push({ node, start: lt })
  }

  if (stack.length !== 1) fail(`标签 <${stack[stack.length - 1].node.tag}> 未闭合`)
  const roots = rootHolder.children
  if (roots.length !== 1 || roots[0].tag !== 'svg') fail('根元素必须是唯一的 <svg>')
  if (rootHolder.text.trim()) fail('根元素外不允许文本')
  const root = roots[0]
  let viewBox: [number, number, number, number] = [0, 0, 960, 540]
  if (root.attrs.viewBox) {
    const parts = root.attrs.viewBox.trim().split(/[\s,]+/).map(v => parseStrictNumber(v, 'viewBox'))
    if (parts.length !== 4 || parts[2] <= 0 || parts[3] <= 0) fail('viewBox 必须是 x y 正宽 正高')
    viewBox = [parts[0], parts[1], parts[2], parts[3]]
  }
  return { root, gradients, viewBox }
}

/** 收集文本内容（合并 tspan 子节点，忽略空白缩进产生的无意义首尾）。 */
function textContentOf(node: SvgNode): string {
  const parts: string[] = []
  if (node.text.trim()) parts.push(node.text)
  for (const child of node.children) {
    if (child.tag === 'tspan') {
      const t = textContentOf(child)
      if (t.trim()) parts.push(t)
    }
  }
  return parts.join('')
}

function estimatedLineWidth(text: string, fontSize: number): number {
  let units = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (code > 0x2e7f) units += 1
    else if (/[A-Z0-9]/.test(ch)) units += 0.62
    else units += 0.52
  }
  return units * fontSize
}

function parseFontFamily(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback
  if (/SimSun|宋体|Songti/i.test(raw)) return 'SimSun'
  if (/KaiTi|楷体/i.test(raw)) return 'KaiTi'
  if (/SimHei|黑体/i.test(raw)) return 'SimHei'
  if (/Microsoft YaHei|微软雅黑/i.test(raw)) return 'Microsoft YaHei'
  if (/Cambria/i.test(raw)) return 'Cambria'
  if (/Georgia/i.test(raw)) return 'Georgia'
  if (/Calibri/i.test(raw)) return 'Calibri'
  if (/Consolas|monospace/i.test(raw)) return 'Consolas'
  return fallback || 'Arial'
}

export interface SvgAssetBinding {
  src: string
  credit?: string
  width?: number
  height?: number
}

export type ChartBindingInput = Omit<SlideChartElement, 'id' | 'x' | 'y' | 'width' | 'height'> &
  Partial<Pick<SlideChartElement, 'x' | 'y' | 'width' | 'height'>>

export type TableBindingInput = Omit<SlideTableElement, 'id' | 'x' | 'y' | 'width' | 'height' | 'rows' | 'cols'> &
  Partial<Pick<SlideTableElement, 'x' | 'y' | 'width' | 'height'>> & { cells: string[][] }

export type SmartArtBindingInput = Omit<SlideSmartArtElement, 'id' | 'x' | 'y' | 'width' | 'height'> &
  Partial<Pick<SlideSmartArtElement, 'x' | 'y' | 'width' | 'height'>>

export interface SvgNativeBindings {
  assets?: Record<string, SvgAssetBinding>
  charts?: Record<string, ChartBindingInput>
  tables?: Record<string, TableBindingInput>
  smartarts?: Record<string, SmartArtBindingInput>
}

export interface SvgConvertOptions extends SvgNativeBindings {
  /** 受限 SVG 源文本 */
  svg: string
  /** 结果 SlidePage.id（稳定 ID） */
  pageId: string
  /** 页面逻辑标题（不含页脚或装饰文字时） */
  title?: string
  /** 默认背景色 */
  background?: string
  /** 元素 ID 前缀；预览与成稿传入同一前缀可生成完全一致的元素 ID */
  idPrefix?: string
  /** 替换 {{TOKEN}} 的槽位文本；缺失的 {{TOKEN}} 一律丢弃，绝不渲染占位符 */
  slotTexts?: Record<string, string>
  /** 页面元数据（模板来源、构图、SVG 来源） */
  design?: SlidePage['design']
  notes?: string
  /** 是否允许把首屏全幅纯底矩形提升为 page.background（默认 true） */
  promoteBackground?: boolean
  /** 复杂图形局部栅格化器（浏览器内注入；Node 或无 canvas 时可缺省） */
  rasterizeComplex?: (svgFragment: string, box: { x: number; y: number; width: number; height: number }) => Promise<string | null>
}

export interface SvgConvertResult {
  page: SlidePage
  warnings: string[]
  /** 未解析到素材的图片槽位数 */
  missingAssets: number
}

interface Box {
  x: number
  y: number
  width: number
  height: number
}

interface WalkContext {
  matrix: Matrix
  opacity: number
  fill: string
  stroke: string | undefined
  strokeWidth: number
  fontSize: number
  fontFamily: string
  bold: boolean
  italic: boolean
  underline: boolean
  align: 'left' | 'center' | 'right'
  slotBounds?: Box
  slotKey?: string
}

function boxFromLocal(boundsAttr: string | undefined, m: Matrix, fallback?: Box): Box | undefined {
  if (!boundsAttr) return fallback
  const [x, y, w, h] = boundsAttr.trim().split(/[\s,]+/).map(Number)
  const p1 = applyMatrix(m, x, y)
  const p2 = applyMatrix(m, x + w, y + h)
  return {
    x: Math.min(p1.x, p2.x),
    y: Math.min(p1.y, p2.y),
    width: Math.max(1, Math.abs(p2.x - p1.x)),
    height: Math.max(1, Math.abs(p2.y - p1.y)),
  }
}

function bboxOfChildren(node: SvgNode, m: Matrix): Box {
  const min = { x: Infinity, y: Infinity }
  const max = { x: -Infinity, y: -Infinity }
  const visit = (n: SvgNode, mat: Matrix) => {
    if (SKIP_TAGS.has(n.tag)) return
    const local = multiplyMatrix(mat, parseTransform(n.attrs.transform))
    const pt = (x: number, y: number) => {
      const p = applyMatrix(local, x, y)
      min.x = Math.min(min.x, p.x)
      min.y = Math.min(min.y, p.y)
      max.x = Math.max(max.x, p.x)
      max.y = Math.max(max.y, p.y)
    }
    if (n.tag === 'rect') {
      const x = Number(n.attrs.x ?? 0)
      const y = Number(n.attrs.y ?? 0)
      const w = Number(n.attrs.width ?? 0)
      const h = Number(n.attrs.height ?? 0)
      pt(x, y)
      pt(x + w, y + h)
    } else if (n.tag === 'circle') {
      const cx = Number(n.attrs.cx ?? 0)
      const cy = Number(n.attrs.cy ?? 0)
      const r = Number(n.attrs.r ?? 0)
      pt(cx - r, cy - r)
      pt(cx + r, cy + r)
    } else if (n.tag === 'ellipse') {
      const cx = Number(n.attrs.cx ?? 0)
      const cy = Number(n.attrs.cy ?? 0)
      const rx = Number(n.attrs.rx ?? 0)
      const ry = Number(n.attrs.ry ?? 0)
      pt(cx - rx, cy - ry)
      pt(cx + rx, cy + ry)
    } else if (n.tag === 'line') {
      pt(Number(n.attrs.x1 ?? 0), Number(n.attrs.y1 ?? 0))
      pt(Number(n.attrs.x2 ?? 0), Number(n.attrs.y2 ?? 0))
    } else if (n.tag === 'path') {
      const tokens = tokenizePath(n.attrs.d ?? '')
      for (const p of pathPoints(tokens)) pt(p[0], p[1])
    } else if (n.tag === 'polygon' || n.tag === 'polyline') {
      const nums = (n.attrs.points ?? '').trim().split(/[\s,]+/).filter(Boolean).map(Number)
      for (let k = 0; k + 1 < nums.length; k += 2) pt(nums[k], nums[k + 1])
    } else if (n.tag === 'text') {
      const x = Number(n.attrs.x ?? 0)
      const y = Number(n.attrs.y ?? 0)
      const fs = Number(n.attrs['font-size'] ?? 20)
      const txt = textContentOf(n)
      const w = estimatedLineWidth(txt, fs)
      pt(x - w, y - fs)
      pt(x + w, y + fs)
    }
    for (const child of n.children) visit(child, local)
  }
  visit(node, m)
  if (!Number.isFinite(min.x)) return { x: 0, y: 0, width: 960, height: 540 }
  return { x: min.x, y: min.y, width: Math.max(1, max.x - min.x), height: Math.max(1, max.y - min.y) }
}

function tokenizePath(d: string): string[] {
  if (/[a-df-np-yA-DF-NP-Y]/.test(d.replace(/e/g, ''))) {
    // 仅允许标准 path 指令字母；其他字母直接视为非法输入
  }
  return d.match(/[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) ?? []
}

/** 提取 path 的采样点（贝塞尔取控制点与终点近似包围盒，足够计算局部画布范围）。 */
function pathPoints(tokens: string[]): [number, number][] {
  const pts: [number, number][] = []
  let i = 0
  let cx = 0
  let cy = 0
  let cmd = ''
  const num = () => Number(tokens[i++])
  while (i < tokens.length) {
    const t = tokens[i]
    if (/^[a-zA-Z]$/.test(t)) {
      cmd = t
      i++
      if (cmd === 'Z' || cmd === 'z') continue
    }
    const rel = cmd >= 'a' && cmd <= 'z'
    const c = cmd.toUpperCase()
    if (c === 'M' || c === 'L') {
      const x = num()
      const y = num()
      cx = rel ? cx + x : x
      cy = rel ? cy + y : y
      pts.push([cx, cy])
      if (c === 'M') cmd = rel ? 'l' : 'L'
    } else if (c === 'H') {
      const x = num()
      cx = rel ? cx + x : x
      pts.push([cx, cy])
    } else if (c === 'V') {
      const y = num()
      cy = rel ? cy + y : y
      pts.push([cx, cy])
    } else if (c === 'C') {
      const x1 = num(), y1 = num(), x2 = num(), y2 = num(), x = num(), y = num()
      pts.push([rel ? cx + x1 : x1, rel ? cy + y1 : y1], [rel ? cx + x2 : x2, rel ? cy + y2 : y2], [rel ? cx + x : x, rel ? cy + y : y])
      cx = rel ? cx + x : x
      cy = rel ? cy + y : y
    } else if (c === 'Q') {
      const x1 = num(), y1 = num(), x = num(), y = num()
      pts.push([rel ? cx + x1 : x1, rel ? cy + y1 : y1], [rel ? cx + x : x, rel ? cy + y : y])
      cx = rel ? cx + x : x
      cy = rel ? cy + y : y
    } else if (c === 'S') {
      const _x2 = num(), _y2 = num(), x = num(), y = num()
      void _x2; void _y2
      cx = rel ? cx + x : x
      cy = rel ? cy + y : y
      pts.push([cx, cy])
    } else if (c === 'T') {
      const x = num(), y = num()
      cx = rel ? cx + x : x
      cy = rel ? cy + y : y
      pts.push([cx, cy])
    } else if (c === 'A') {
      const rx = num(), ry = num(), rot = num(), large = num(), sweep = num(), x = num(), y = num()
      void rot; void large; void sweep
      pts.push([cx + rx, cy + ry], [rel ? cx + x : x, rel ? cy + y : y])
      cx = rel ? cx + x : x
      cy = rel ? cy + y : y
    } else {
      fail(`path 包含不支持的指令 ${t}`)
    }
  }
  return pts
}

function validateNoLeftoverTokens(text: string): string {
  return text.replace(/\{\{[A-Z0-9_]+\}\}/g, '').replace(/[ \t]{2,}/g, ' ').trim()
}

function fillFromContext(ctx: WalkContext, gradients: Record<string, GradientStop[]>): { fill: string; alpha: number } {
  const c = normalizeColor(ctx.fill, gradients)
  if (!c || c.isNone) return { fill: 'transparent', alpha: 0 }
  return { fill: c.color, alpha: c.alpha }
}

function buildPathSvg(node: SvgNode, extraAttrs: Record<string, string>): string {
  const attrs = { ...extraAttrs, ...node.attrs }
  if (attrs.fill === 'url(#sky)' || attrs.fill?.startsWith('url(')) attrs.fill = '#64748B'
  const attrText = Object.entries(attrs)
    .filter(([k]) => !['style', 'id', 'data-pptx-carrier'].includes(k) && !k.startsWith('data-pptx-placeholder'))
    .map(([k, v]) => `${k}="${escapeXmlText(v)}"`)
    .join(' ')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540"><${node.tag} ${attrText}/></svg>`
}

/**
 * 将受限 SVG 转成可编辑 SlidePage。任何校验异常都在抛出前完成，不修改传入的外部状态。
 */
function runSvgConversion(options: SvgConvertOptions, deferComplex: boolean): {
  result: SvgConvertResult
  rasterUpgrades: { placeholderId: string; fallbackId: string; fragment: string; box: Box }[]
} {
  const parsed = parseConstrainedSvg(options.svg)
  const [vx, vy, vw, vh] = parsed.viewBox
  const rootMatrix: Matrix = [960 / vw, 0, 0, 540 / vh, (-vx * 960) / vw, (-vy * 540) / vh]
  const gradients = parsed.gradients
  const idPrefix = options.idPrefix || options.pageId
  let seq = 0
  const nextId = (kind: string) => `${idPrefix}-${kind}-${seq++}`

  const shapes: SlideShapeElement[] = []
  const images: SlideImageElement[] = []
  const elements: SlideTextElement[] = []
  const tables: SlideTableElement[] = []
  const charts: SlideChartElement[] = []
  const smartarts: SlideSmartArtElement[] = []
  const layerOrder: string[] = []
  const fallbacks: SlideFallbackRecord[] = []
  const warnings: string[] = []
  const rasterUpgrades: { placeholderId: string; fallbackId: string; fragment: string; box: Box }[] = []
  let missingAssets = 0
  let background = options.background ?? '#FFFFFF'
  let backgroundPromoted = false
  let titleText = options.title ?? ''

  const isPicturePlaceholder = (node: SvgNode) =>
    node.attrs['data-pptx-placeholder'] === 'picture' ||
    node.attrs['data-slot'] === 'image' ||
    node.attrs['data-native-image'] !== undefined

  const isChartPlaceholder = (node: SvgNode) =>
    node.attrs['data-pptx-placeholder'] === 'chart' ||
    node.attrs['data-pptx-replace-with'] === 'chart' ||
    node.attrs['data-native-chart'] !== undefined ||
    node.attrs['data-slot'] === 'chart'

  const isTablePlaceholder = (node: SvgNode) =>
    node.attrs['data-pptx-placeholder'] === 'table' ||
    node.attrs['data-pptx-replace-with'] === 'table' ||
    node.attrs['data-native-table'] !== undefined ||
    node.attrs['data-slot'] === 'table'

  function bindingKey(node: SvgNode, fallbackPrefix: string): string {
    return node.attrs['data-asset'] || node.attrs[`data-native-${fallbackPrefix}`] || node.attrs['data-slot-key'] || 'main'
  }

  function emitPicture(node: SvgNode, ctx: WalkContext): void {
    const bounds = boxFromLocal(node.attrs['data-pptx-bounds'], ctx.matrix, undefined) ?? bboxOfChildren(node, ctx.matrix)
    const imageChild = node.children.find(c => c.tag === 'image')
    const explicitKey = node.attrs['data-asset'] || imageChild?.attrs['data-asset'] ||
      (imageChild?.attrs.href?.startsWith('asset:') ? imageChild.attrs.href.slice(6) : undefined)
    const idxKey = node.attrs['data-pptx-idx'] ? `image-${node.attrs['data-pptx-idx']}` : undefined
    const key = explicitKey || idxKey || bindingKey(node, 'image')
    const asset = options.assets?.[key] ??
      (explicitKey ? undefined : options.assets?.main) ??
      (idxKey ? options.assets?.main : undefined)
    if (!asset) {
      missingAssets += 1
      warnings.push(`素材槽位 ${key} 未绑定可用图片，已省略占位图并保留原生文字`)
      return
    }
    if (!/^data:image\/(?:png|jpe?g|webp|gif|bmp);base64,/i.test(asset.src) && !/^data:image\/svg\+xml[;,]/i.test(asset.src)) {
      fail('内部绑定素材必须是无外链的 data URL')
    }
    const id = nextId('image')
    images.push({
      id,
      src: asset.src,
      credit: asset.credit,
      x: Math.round(bounds.x * 10) / 10,
      y: Math.round(bounds.y * 10) / 10,
      width: Math.max(1, Math.round(bounds.width * 10) / 10),
      height: Math.max(1, Math.round(bounds.height * 10) / 10),
      opacity: 1,
      fit: node.attrs['data-fit'] === 'contain' || node.attrs.preserveAspectRatio?.includes('meet') ? 'contain' : 'cover',
    })
    layerOrder.push(id)
  }

  function emitChart(node: SvgNode, ctx: WalkContext): void {
    const bounds = boxFromLocal(node.attrs['data-pptx-bounds'], ctx.matrix, undefined) ?? bboxOfChildren(node, ctx.matrix)
    const key = node.attrs['data-native-chart'] || node.attrs['data-slot-key'] || 'main'
    const data = options.charts?.[key] ?? (Object.keys(options.charts ?? {}).length === 1 ? Object.values(options.charts ?? {})[0] : undefined)
    if (data) {
      const id = nextId('chart')
      const chart: SlideChartElement = {
        ...data,
        id,
        x: data.x ?? Math.round(bounds.x),
        y: data.y ?? Math.round(bounds.y),
        width: data.width ?? Math.round(bounds.width),
        height: data.height ?? Math.round(bounds.height),
      }
      charts.push(chart)
      layerOrder.push(id)
      return
    }
    // 缺数据时保留模板自带的原生图形回退（rect/line/text），不伪造数值。
    warnings.push('图表槽位没有提供结构化数据，已保留模板的可编辑图形回退')
    const startIndex = shapes.length + images.length + tables.length
    for (const child of node.children) walk(child, ctx, true)
    fallbacks.push({
      id: nextId('fallback'),
      kind: 'native-approx',
      reason: '图表缺少结构化数据绑定，保留模板可编辑图形，未伪造数值',
      x: Math.round(bounds.x), y: Math.round(bounds.y),
      width: Math.round(bounds.width), height: Math.round(bounds.height),
      sourceSvg: node.raw.slice(0, SVG_LIMITS.maxFallbackSourceChars),
      replaceAssetIds: [...shapes, ...images, ...tables].map(item => item.id).filter(id => layerOrder.indexOf(id) >= startIndex),
    })
  }

  function emitTable(node: SvgNode, ctx: WalkContext): void {
    const bounds = boxFromLocal(node.attrs['data-pptx-bounds'], ctx.matrix, undefined) ?? bboxOfChildren(node, ctx.matrix)
    const key = node.attrs['data-native-table'] || node.attrs['data-slot-key'] || 'main'
    const data = options.tables?.[key] ?? (Object.keys(options.tables ?? {}).length === 1 ? Object.values(options.tables ?? {})[0] : undefined)
    if (data && data.cells.length) {
      const cols = Math.max(1, ...data.cells.map(r => r.length))
      const cells = data.cells.map(row => Array.from({ length: cols }, (_, i) => row[i] ?? ''))
      const id = nextId('table')
      tables.push({
        ...data,
        id,
        cells,
        rows: cells.length,
        cols,
        x: data.x ?? Math.round(bounds.x),
        y: data.y ?? Math.round(bounds.y),
        width: data.width ?? Math.round(bounds.width),
        height: data.height ?? Math.round(bounds.height),
        header: data.header ?? true,
      })
      layerOrder.push(id)
      return
    }
    warnings.push('表格槽位没有提供数据，已保留模板图形回退')
    const startLayer = layerOrder.length
    for (const child of node.children) walk(child, ctx, true)
    fallbacks.push({
      id: nextId('fallback'),
      kind: 'native-approx',
      reason: '表格缺少数据绑定，保留模板可编辑图形回退',
      x: Math.round(bounds.x), y: Math.round(bounds.y),
      width: Math.round(bounds.width), height: Math.round(bounds.height),
      sourceSvg: node.raw.slice(0, SVG_LIMITS.maxFallbackSourceChars),
      replaceAssetIds: layerOrder.slice(startLayer),
    })
  }

  function emitSmartArt(node: SvgNode, ctx: WalkContext): boolean {
    if (node.attrs['data-smartart'] === undefined && node.attrs['data-slot'] !== 'smartart') return false
    const bounds = boxFromLocal(node.attrs['data-pptx-bounds'], ctx.matrix, undefined) ?? bboxOfChildren(node, ctx.matrix)
    const key = node.attrs['data-smartart'] || node.attrs['data-slot-key'] || 'main'
    const data = options.smartarts?.[key]
    if (!data) return false
    const id = nextId('smartart')
    smartarts.push({ ...data, id, x: data.x ?? Math.round(bounds.x), y: data.y ?? Math.round(bounds.y), width: data.width ?? Math.round(bounds.width), height: data.height ?? Math.round(bounds.height) })
    layerOrder.push(id)
    return true
  }

  function walkContextOf(node: SvgNode, parent: WalkContext): WalkContext {
    const ctx: WalkContext = { ...parent }
    if (node.attrs.fill !== undefined) ctx.fill = node.attrs.fill
    if (node.attrs.stroke !== undefined) ctx.stroke = node.attrs.stroke
    if (node.attrs['stroke-width'] !== undefined) ctx.strokeWidth = parseStrictNumber(node.attrs['stroke-width'], 'stroke-width')
    if (node.attrs['font-size'] !== undefined) ctx.fontSize = parseStrictNumber(node.attrs['font-size'], 'font-size')
    if (node.attrs['font-family'] !== undefined) ctx.fontFamily = parseFontFamily(node.attrs['font-family'], parent.fontFamily)
    if (node.attrs['font-weight'] !== undefined) {
      const fw = node.attrs['font-weight']
      ctx.bold = fw === 'bold' || fw === 'bolder' || (Number(fw) >= 600)
    }
    if (node.attrs['font-style'] !== undefined) ctx.italic = node.attrs['font-style'] === 'italic'
    if (node.attrs['text-decoration'] !== undefined) ctx.underline = node.attrs['text-decoration'].includes('underline')
    if (node.attrs['text-anchor'] !== undefined) {
      const ta = node.attrs['text-anchor']
      ctx.align = ta === 'middle' ? 'center' : ta === 'end' ? 'right' : 'left'
    }
    const op = parseOpacity(node.attrs.opacity, 1)
    const fop = node.attrs['fill-opacity'] !== undefined ? parseOpacity(node.attrs['fill-opacity'], 1) : 1
    ctx.opacity = parent.opacity * op * fop
    if (node.attrs['data-pptx-bounds']) {
      ctx.slotBounds = boxFromLocal(node.attrs['data-pptx-bounds'], ctx.matrix, undefined)
    }
    return ctx
  }

  function emitTextFrame(rawText: string, node: SvgNode, ctx: WalkContext, canvasBaseline?: { x: number; y: number }): void {
    const clean = validateNoLeftoverTokens(rawText).replace(/\r/g, '').trim()
    if (!clean) return
    const scale = matrixScale(ctx.matrix)
    const fontSize = Math.max(10, Math.min(96, Math.round(ctx.fontSize * scale * 10) / 10))
    const color = normalizeColor(ctx.fill, gradients)
    const fill = color && !color.isNone ? color.color : '#1E293B'
    const slot = ctx.slotBounds
    const localX = parseStrictNumber(node.attrs.x, 'text.x', slot ? slot.x : 0)
    const localY = parseStrictNumber(node.attrs.y, 'text.y', 40)
    const p = canvasBaseline ?? applyMatrix(ctx.matrix, localX, localY)
    const anchorX = p.x
    const widestLine = clean.split('\n').reduce((m, line) => Math.max(m, estimatedLineWidth(line, fontSize)), 0)
    let width = Math.min(936, Math.max(fontSize * 1.5, widestLine * 1.12))
    let x = anchorX
    if (ctx.align === 'center') x = anchorX - width / 2
    else if (ctx.align === 'right') x = anchorX - width
    if (slot) {
      x = Math.max(slot.x, Math.min(x, slot.x + slot.width - 24))
      width = Math.min(width, Math.max(40, slot.x + slot.width - x))
      if (ctx.align === 'center' && Math.abs(anchorX - (slot.x + slot.width / 2)) < slot.width * 0.25) {
        x = slot.x
        width = slot.width
      }
    }
    if (x < 8) x = 8
    if (x + width > 952) width = Math.max(40, 952 - x)
    const top = slot ? Math.max(slot.y, p.y - fontSize * 1.05) : p.y - fontSize * 1.05
    const id = nextId('text')
    const isTitle = !titleText || (!options.title && elements.length === 0 && fontSize >= 24)
    elements.push({
      id,
      x: Math.round(x * 10) / 10,
      y: Math.max(4, Math.round(top * 10) / 10),
      width: Math.round(width * 10) / 10,
      text: clean,
      fontSize,
      fill,
      fontFamily: ctx.fontFamily,
      bold: ctx.bold,
      italic: ctx.italic || undefined,
      underline: ctx.underline || undefined,
      align: ctx.align,
    })
    if (isTitle && !options.title && !titleText) titleText = clean.split('\n')[0].slice(0, 120)
  }

  function collectComplex(node: SvgNode, ctx: WalkContext): void {
    const bounds = bboxOfChildren(node, ctx.matrix)
    const box: Box = {
      x: Math.max(0, Math.round(bounds.x)),
      y: Math.max(0, Math.round(bounds.y)),
      width: Math.min(960 - Math.max(0, bounds.x), Math.max(1, Math.round(bounds.width))),
      height: Math.min(540 - Math.max(0, bounds.y), Math.max(1, Math.round(bounds.height))),
    }
    if (box.width <= 1 || box.height <= 1) return
    const fragment = buildPathSvg(node, {
      fill: ctx.fill === 'transparent' ? 'none' : ctx.fill,
      stroke: ctx.stroke && ctx.stroke !== 'transparent' ? ctx.stroke : 'none',
      'stroke-width': String(ctx.strokeWidth),
      opacity: String(Math.min(1, ctx.opacity)),
    })
    const approx = emitApproxShape(box, ctx, fragment, node)
    if (deferComplex && rasterUpgrades.length < SVG_LIMITS.maxRasterPerPage) {
      rasterUpgrades.push({ ...approx, fragment, box })
    }
  }

  function emitApproxShape(box: Box, ctx: WalkContext, fragment: string, node: SvgNode): { placeholderId: string; fallbackId: string } {
    const fillInfo = fillFromContext(ctx, gradients)
    const id = nextId('shape')
    shapes.push({
      id,
      kind: node.tag === 'ellipse' || node.tag === 'circle' ? 'ellipse' : 'roundRect',
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      fill: fillInfo.fill === 'transparent' ? 'transparent' : fillInfo.fill,
      stroke: ctx.stroke && ctx.stroke !== 'none' ? normalizeColor(ctx.stroke)?.color : undefined,
      strokeWidth: ctx.strokeWidth,
      radius: 8,
      opacity: Math.round(Math.min(1, ctx.opacity) * 1000) / 1000,
    })
    layerOrder.push(id)
    const fallbackId = nextId('fallback')
    fallbacks.push({
      id: fallbackId,
      kind: 'native-approx',
      reason: '复杂路径以可编辑原生圆角矩形/椭圆近似呈现，可回退移除此近似层',
      ...box,
      sourceSvg: fragment.slice(0, SVG_LIMITS.maxFallbackSourceChars),
      replaceAssetIds: [id],
    })
    return { placeholderId: id, fallbackId }
  }

  function walk(node: SvgNode, parentCtx: WalkContext, forceShow = false): void {
    if (node.tag === 'lineargradient' || node.tag === 'radialgradient' || node.tag === 'stop') return
    if (node.tag === 'defs' && !forceShow) return
    if (SKIP_TAGS.has(node.tag)) return
    const local = multiplyMatrix(parentCtx.matrix, parseTransform(node.attrs.transform))
    const ctx = walkContextOf(node, { ...parentCtx, matrix: local })
    ctx.matrix = local

    if (!forceShow && isPicturePlaceholder(node)) {
      emitPicture(node, ctx)
      return
    }
    if (!forceShow && isChartPlaceholder(node)) {
      emitChart(node, ctx)
      return
    }
    if (!forceShow && isTablePlaceholder(node)) {
      emitTable(node, ctx)
      return
    }
    if (!forceShow && emitSmartArt(node, ctx)) return

    if (node.tag === 'svg' || node.tag === 'g') {
      for (const child of node.children) walk(child, ctx, forceShow)
      return
    }

    if (node.tag === 'rect') {
      const x = parseStrictNumber(node.attrs.x, 'rect.x', 0)
      const y = parseStrictNumber(node.attrs.y, 'rect.y', 0)
      const w = parseStrictNumber(node.attrs.width, 'rect.width', 0)
      const h = parseStrictNumber(node.attrs.height, 'rect.height', 0)
      if (w <= 0 || h <= 0) return
      const p1 = applyMatrix(local, x, y)
      const p2 = applyMatrix(local, x + w, y + h)
      const bx = Math.min(p1.x, p2.x)
      const by = Math.min(p1.y, p2.y)
      const bw = Math.abs(p2.x - p1.x)
      const bh = Math.abs(p2.y - p1.y)
      if (bw < 0.5 || bh < 0.5) return
      const scale = matrixScale(local)
      const fillInfo = fillFromContext(ctx, gradients)
      const strokeColor = ctx.stroke && ctx.stroke !== 'none' ? normalizeColor(ctx.stroke, gradients) : null
      const rx = parseStrictNumber(node.attrs.rx, 'rect.rx', 0) * scale
      const isFullRect = bw >= 940 && bh >= 520
      if (options.promoteBackground !== false && !backgroundPromoted && !forceShow && isFullRect &&
        fillInfo.fill !== 'transparent' && !node.attrs.stroke && node.attrs.fill !== 'none' &&
        (node.attrs['data-pptx-layer'] === 'master' || (shapes.length === 0 && images.length === 0))) {
        background = fillInfo.fill
        backgroundPromoted = true
        return
      }
      const id = nextId('shape')
      shapes.push({
        id,
        kind: rx > 0.5 ? 'roundRect' : 'rect',
        x: Math.round(bx * 10) / 10,
        y: Math.round(by * 10) / 10,
        width: Math.round(bw * 10) / 10,
        height: Math.round(bh * 10) / 10,
        fill: fillInfo.fill,
        stroke: strokeColor && !strokeColor.isNone ? strokeColor.color : undefined,
        strokeWidth: strokeColor && !strokeColor.isNone ? Math.max(0.5, ctx.strokeWidth * scale) : undefined,
        radius: rx > 0.5 ? Math.min(Math.min(bw, bh) / 2, Math.round(rx * 10) / 10) : undefined,
        opacity: Math.round(Math.min(1, ctx.opacity) * 1000) / 1000,
      })
      layerOrder.push(id)
      return
    }

    if (node.tag === 'circle' || node.tag === 'ellipse') {
      const cx = parseStrictNumber(node.attrs.cx, 'cx', 0)
      const cy = parseStrictNumber(node.attrs.cy, 'cy', 0)
      const rx = parseStrictNumber(node.attrs[node.tag === 'circle' ? 'r' : 'rx'], 'rx', 0)
      const ry = parseStrictNumber(node.attrs[node.tag === 'circle' ? 'r' : 'ry'], 'ry', 0)
      const p1 = applyMatrix(local, cx - rx, cy - ry)
      const p2 = applyMatrix(local, cx + rx, cy + ry)
      const bw = Math.abs(p2.x - p1.x)
      const bh = Math.abs(p2.y - p1.y)
      if (bw < 0.5 || bh < 0.5) return
      const scale = matrixScale(local)
      const fillInfo = fillFromContext(ctx, gradients)
      const strokeColor = ctx.stroke && ctx.stroke !== 'none' ? normalizeColor(ctx.stroke, gradients) : null
      const id = nextId('shape')
      shapes.push({
        id,
        kind: 'ellipse',
        x: Math.round(Math.min(p1.x, p2.x) * 10) / 10,
        y: Math.round(Math.min(p1.y, p2.y) * 10) / 10,
        width: Math.round(bw * 10) / 10,
        height: Math.round(bh * 10) / 10,
        fill: fillInfo.fill,
        stroke: strokeColor && !strokeColor.isNone ? strokeColor.color : undefined,
        strokeWidth: strokeColor && !strokeColor.isNone ? Math.max(0.5, ctx.strokeWidth * scale) : undefined,
        opacity: Math.round(Math.min(1, ctx.opacity) * 1000) / 1000,
      })
      layerOrder.push(id)
      return
    }

    if (node.tag === 'line') {
      const p1 = applyMatrix(local, parseStrictNumber(node.attrs.x1, 'x1', 0), parseStrictNumber(node.attrs.y1, 'y1', 0))
      const p2 = applyMatrix(local, parseStrictNumber(node.attrs.x2, 'x2', 0), parseStrictNumber(node.attrs.y2, 'y2', 0))
      const strokeRaw = ctx.stroke && ctx.stroke !== 'none' ? ctx.stroke : ctx.fill
      const strokeColor = normalizeColor(strokeRaw, gradients)
      const color = strokeColor && !strokeColor.isNone ? strokeColor.color : '#64748B'
      const sw = Math.max(1, ctx.strokeWidth * matrixScale(local))
      const id = nextId('shape')
      if (Math.abs(p2.y - p1.y) < 1) {
        const x = Math.min(p1.x, p2.x)
        const w = Math.max(sw, Math.abs(p2.x - p1.x))
        shapes.push({ id, kind: 'line', x, y: (p1.y + p2.y) / 2 - sw / 2, width: w, height: sw, fill: color, stroke: color, strokeWidth: sw })
      } else {
        // 垂直/斜线用细原生矩形表达，保证 Konva、缩略图和 PPTX 三端像素一致。
        const x = Math.min(p1.x, p2.x)
        const y = Math.min(p1.y, p2.y)
        shapes.push({
          id,
          kind: 'rect',
          x: Math.abs(p2.x - p1.x) < 1 ? x - sw / 2 : x,
          y,
          width: Math.max(sw, Math.abs(p2.x - p1.x)),
          height: Math.max(sw, Math.abs(p2.y - p1.y)),
          fill: color,
        })
      }
      layerOrder.push(id)
      return
    }

    if (node.tag === 'text') {
      // 相同样式的 <tspan x=... dy=...> 合并为一个可编辑文本框（\n 分隔），样式变化时拆分为顺序文本框。
      interface LineGroup { texts: string[]; ctx: WalkContext; baseline: number }
      const groups: LineGroup[] = []
      let lastBaseline = parseStrictNumber(node.attrs.y, 'text.y', 40)
      const styleKey = (c: WalkContext) => `${c.fontSize}|${c.fill}|${c.bold}|${c.fontFamily}|${c.align}`
      const pushLine = (text: string, cctx: WalkContext, baseline: number) => {
        const last = groups[groups.length - 1]
        if (last && styleKey(last.ctx) === styleKey(cctx)) last.texts.push(text)
        else groups.push({ texts: [text], ctx: cctx, baseline })
      }
      if (node.text.trim()) pushLine(node.text.trim(), ctx, lastBaseline)
      for (const child of node.children) {
        if (child.tag !== 'tspan') continue
        const t = textContentOf(child).trim()
        if (!t) continue
        const cctx = walkContextOf(child, { ...ctx, matrix: local })
        cctx.matrix = local
        const dy = child.attrs.dy !== undefined ? parseStrictNumber(child.attrs.dy, 'tspan.dy') : 0
        const hasOwnX = child.attrs.x !== undefined
        if (!hasOwnX && dy === 0 && groups.length) {
          // 行内 run：并入当前文本帧，保持单一可编辑段落框。
          groups[groups.length - 1].texts[groups[groups.length - 1].texts.length - 1] += t
          continue
        }
        if (dy !== 0) lastBaseline += dy
        else if (groups.length) lastBaseline += cctx.fontSize * 1.3
        pushLine(t, cctx, lastBaseline)
      }
      for (const group of groups) {
        const origin = applyMatrix(local, parseStrictNumber(node.attrs.x, 'text.x', 0), group.baseline)
        emitTextFrame(group.texts.join('\n'), node, group.ctx, origin)
      }
      return
    }

    if (node.tag === 'image') {
      // 未在 picture 槽位内的独立 image：仅接受内部 asset key。
      const key = node.attrs['data-asset'] || node.attrs.href?.replace(/^asset:|^#/, '') || ''
      const asset = options.assets?.[key]
      if (!asset) {
        missingAssets += 1
        return
      }
      if (!/^data:image\/(png|jpe?g|webp|gif|bmp);base64,/i.test(asset.src) && !/^data:image\/svg\+xml[;,]/i.test(asset.src)) {
        fail('绑定图片必须来自内部安全素材源')
      }
      const x = parseStrictNumber(node.attrs.x, 'image.x', 0)
      const y = parseStrictNumber(node.attrs.y, 'image.y', 0)
      const w = parseStrictNumber(node.attrs.width, 'image.width', 100)
      const h = parseStrictNumber(node.attrs.height, 'image.height', 100)
      const p1 = applyMatrix(local, x, y)
      const p2 = applyMatrix(local, x + w, y + h)
      const id = nextId('image')
      images.push({
        id,
        src: asset.src,
        credit: asset.credit,
        x: Math.min(p1.x, p2.x),
        y: Math.min(p1.y, p2.y),
        width: Math.max(1, Math.abs(p2.x - p1.x)),
        height: Math.max(1, Math.abs(p2.y - p1.y)),
        opacity: Math.round(Math.min(1, ctx.opacity) * 1000) / 1000,
        fit: node.attrs.preserveAspectRatio?.includes('meet') || node.attrs['data-fit'] === 'contain' ? 'contain' : 'cover',
      })
      layerOrder.push(id)
      return
    }

    if (node.tag === 'path' || node.tag === 'polygon' || node.tag === 'polyline') {
      if (node.tag === 'path') {
        // 先拦截语法非法的 path 指令（fail-closed）。
        tokenizePath(node.attrs.d ?? '').forEach(t => {
          if (/^[a-zA-Z]$/.test(t) && !'MmLlHhVvCcSsQqTtAaZz'.includes(t)) fail(`非法 path 指令 ${t}`)
        })
        void pathPoints(tokenizePath(node.attrs.d ?? ''))
      }
      // 简单轴对齐闭合矩形路径直接转原生 rect，其余进入局部降级通道。
      const simpleBox = simpleRectPath(node, local)
      if (simpleBox) {
        const fillInfo = fillFromContext(ctx, gradients)
        const id = nextId('shape')
        shapes.push({ id, kind: 'rect', ...simpleBox, fill: fillInfo.fill, opacity: ctx.opacity })
        layerOrder.push(id)
      } else {
        collectComplex(node, ctx)
      }
    }
  }

  walk(parsed.root, {
    matrix: rootMatrix,
    opacity: 1,
    fill: '#1E293B',
    stroke: undefined,
    strokeWidth: 1,
    fontSize: 20,
    fontFamily: 'Arial',
    bold: false,
    italic: false,
    underline: false,
    align: 'left',
  }, false)

  // 确保 elements[0] 为标题（与缩略图、导出、现有测试保持一致）。
  const finalTitle = (titleText || options.title || '未命名页面').split('\n')[0].slice(0, 120)
  if (elements.length) {
    const titleIdx = elements.findIndex(el => el.text.split('\n')[0] === finalTitle || el.text === finalTitle)
    if (titleIdx > 0) {
      const [found] = elements.splice(titleIdx, 1)
      elements.unshift(found)
    }
  }

  const page: SlidePage = {
    id: options.pageId,
    title: options.title || finalTitle,
    elements,
    background,
    layerOrder,
  }
  if (shapes.length) page.shapes = shapes
  if (images.length) page.images = images
  if (tables.length) page.tables = tables
  if (charts.length) page.charts = charts
  if (smartarts.length) page.smartarts = smartarts
  if (options.notes) page.notes = options.notes
  if (options.design) {
    page.design = { ...options.design, fallbacks }
  }
  return { result: { page, warnings, missingAssets }, rasterUpgrades }
}

/** 同步原生转换：复杂路径立即以原生近似对象输出，适合缩略图等同步预览场景。 */
export function convertSvgToSlideSync(options: SvgConvertOptions): SvgConvertResult {
  return runSvgConversion(options, false).result
}

/**
 * 异步原生转换：先同步生成完整原生页面，再尝试把有限数量的复杂路径局部栅格化为同 ID 图片层。
 * 栅格化超时或失败时保留原生近似层及其可见可回退记录。
 */
export async function convertSvgToSlide(options: SvgConvertOptions): Promise<SvgConvertResult> {
  const { result, rasterUpgrades } = runSvgConversion(options, Boolean(options.rasterizeComplex))
  if (!options.rasterizeComplex) return result
  const page = result.page
  const shapes = page.shapes ?? []
  const images = page.images ?? []
  const fallbacks = page.design?.fallbacks ?? []
  for (const upgrade of rasterUpgrades) {
    let src: string | null = null
    try {
      src = await withTimeout(options.rasterizeComplex(upgrade.fragment, upgrade.box), 5_000)
    } catch {
      src = null
    }
    if (src && /^data:image\/png;base64,/i.test(src)) {
      const idx = shapes.findIndex(s => s.id === upgrade.placeholderId)
      if (idx >= 0) shapes.splice(idx, 1)
      images.push({ id: upgrade.placeholderId, src, x: upgrade.box.x, y: upgrade.box.y, width: upgrade.box.width, height: upgrade.box.height })
      const fb = fallbacks.find(f => f.id === upgrade.fallbackId)
      if (fb) {
        fb.kind = 'raster'
        fb.reason = '复杂路径或曲线暂不能映射为基础原生形状，仅局部栅格化该图形'
      }
    }
  }
  // 升级循环可能把最初为空（未挂载到 page）的 images 数组填入了元素，显式同步属性引用。
  page.shapes = shapes.length ? shapes : undefined
  page.images = images.length ? images : undefined
  return result
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('局部效果渲染超时')), ms)
    work.then(value => {
      clearTimeout(timer)
      resolve(value)
    }, error => {
      clearTimeout(timer)
      reject(error)
    })
  })
}

function simpleRectPath(node: SvgNode, m: Matrix): Omit<Box, 'x' | 'y'> & { x: number; y: number } | null {
  if (node.tag === 'path') {
    const d = node.attrs.d ?? ''
    if (/[CcSsQqTtAa]/.test(d)) return null
  }
  const tokens = node.tag === 'path' ? tokenizePath(node.attrs.d ?? '') : (node.attrs.points ?? '').trim().split(/[\s,]+/).filter(Boolean)
  const pts = node.tag === 'path' ? pathPoints(tokens) : (() => {
    const out: [number, number][] = []
    const nums = tokens.map(Number)
    for (let i = 0; i + 1 < nums.length; i += 2) out.push([nums[i], nums[i + 1]])
    return out
  })()
  if (pts.length < 4 || pts.length > 5) return null
  const mapped = pts.map(([x, y]) => applyMatrix(m, x, y))
  const xs = [...new Set(mapped.map(p => Math.round(p.x * 10) / 10))].sort((a, b) => a - b)
  const ys = [...new Set(mapped.map(p => Math.round(p.y * 10) / 10))].sort((a, b) => a - b)
  if (xs.length !== 2 || ys.length !== 2) return null
  const bx = xs[0]
  const by = ys[0]
  const bw = xs[1] - xs[0]
  const bh = ys[1] - ys[0]
  if (bw < 1 || bh < 1) return null
  return { x: bx, y: by, width: bw, height: bh }
}

/**
 * 回退某条局部降级记录：只移除该降级记录及其替代对象，其他原生对象与手工编辑原样保留。
 */
export function revertSlideFallback(page: SlidePage, fallbackId: string): SlidePage {
  const records = page.design?.fallbacks ?? []
  const target = records.find(r => r.id === fallbackId)
  if (!target) return page
  const remove = new Set(target.replaceAssetIds)
  const filterShapes = (page.shapes ?? []).filter(item => !remove.has(item.id))
  const filterImages = (page.images ?? []).filter(item => !remove.has(item.id))
  const next: SlidePage = {
    ...page,
    elements: page.elements.map(el => ({ ...el })),
    shapes: filterShapes.length ? filterShapes : undefined,
    images: filterImages.length ? filterImages : undefined,
    layerOrder: (page.layerOrder ?? []).filter(id => !remove.has(id)),
    design: page.design ? { ...page.design, fallbacks: records.filter(r => r.id !== fallbackId) } : undefined,
  }
  return next
}
