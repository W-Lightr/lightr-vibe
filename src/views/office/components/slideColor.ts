// 纯颜色与 WCAG 对比度工具：支持半透明叠层合成（用于蒙版上的真实文字对比度计算）。

export function parseHexChannels(hex: string): [number, number, number] | null {
  if (typeof hex !== 'string') return null
  const raw = hex.trim()
  if (raw.toLowerCase() === 'transparent') return null
  if (!raw.startsWith('#')) return null
  let h = raw.slice(1)
  if (h.length === 3 || h.length === 4) h = h.split('').map(c => c + c).join('')
  if (h.length !== 6 && h.length !== 8) return null
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(h)) return null
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ]
}

export function hexAlpha(hex: string): number {
  if (typeof hex !== 'string') return 1
  const h = hex.trim().replace('#', '')
  if (h.length === 8 && /^[0-9a-f]{8}$/i.test(h)) return parseInt(h.slice(6, 8), 16) / 255
  return 1
}

function toHex2(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
}

export function rgbChannelsToHex(r: number, g: number, b: number): string {
  return `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`.toUpperCase()
}

/** 前景色以 alpha 覆盖背景色（标准 sRGB alpha compositing），返回不透明 #RRGGBB。 */
export function compositeOver(fgHex: string, fgAlpha: number, bgHex: string): string {
  const fg = parseHexChannels(fgHex) ?? [0, 0, 0]
  const bg = parseHexChannels(bgHex) ?? [255, 255, 255]
  const a = Math.min(1, Math.max(0, fgAlpha * hexAlpha(fgHex)))
  return rgbChannelsToHex(
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a),
  )
}

export function relativeLuminance(hex: string): number | undefined {
  const c = parseHexChannels(hex)
  if (!c) return undefined
  const lin = c.map(v => {
    const s = v / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return lin[0] * 0.2126 + lin[1] * 0.7152 + lin[2] * 0.0722
}

export function contrastRatioHex(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  if (l1 === undefined || l2 === undefined) return 21
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

export function blendHex(a: string, b: string, t: number): string {
  const ca = parseHexChannels(a) ?? [0, 0, 0]
  const cb = parseHexChannels(b) ?? [255, 255, 255]
  const k = Math.min(1, Math.max(0, t))
  return rgbChannelsToHex(
    ca[0] + (cb[0] - ca[0]) * k,
    ca[1] + (cb[1] - ca[1]) * k,
    ca[2] + (cb[2] - ca[2]) * k,
  )
}

/** 在保持色相方向的前提下微调颜色亮度，直到与背景达到 minRatio（无解时取纯黑/纯白最优解）。 */
export function ensureContrast(fg: string, bg: string, minRatio: number): string {
  const cleanBg = parseHexChannels(bg) ? bg : '#FFFFFF'
  const start = parseHexChannels(fg) ? fg.toUpperCase() : (relativeLuminance(cleanBg) ?? 1) > 0.3 ? '#111827' : '#FFFFFF'
  if (contrastRatioHex(start, cleanBg) >= minRatio) return start
  const bgLum = relativeLuminance(cleanBg) ?? 1
  const target = bgLum > 0.28 ? '#000000' : '#FFFFFF'
  let best = start
  let bestRatio = contrastRatioHex(start, cleanBg)
  for (let i = 1; i <= 20; i++) {
    const candidate = blendHex(start, target, i / 20)
    const ratio = contrastRatioHex(candidate, cleanBg)
    if (ratio > bestRatio) {
      best = candidate
      bestRatio = ratio
    }
    if (ratio >= minRatio) return candidate
  }
  return contrastRatioHex(target, cleanBg) > bestRatio ? target : best
}

export function isDarkColor(hex: string): boolean {
  return (relativeLuminance(hex) ?? 1) < 0.25
}
