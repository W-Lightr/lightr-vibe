// 生图尺寸授权：档位只用于界面和 Agent 输入，渠道始终收到实际的 WxH。
export type ImageResolution = 'auto' | '1K' | '2K' | '4K' | 'custom'

export interface ImageDimensions {
  width: number
  height: number
}

interface ImageRatio {
  width: number
  height: number
}

const TIER_EDGE: Record<'1K' | '2K' | '4K', number> = {
  '1K': 1024,
  '2K': 2048,
  '4K': 4096,
}
const MAX_EDGE = 8192
const MAX_PIXELS = 24_000_000

export function alignImageEdge(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  return Math.max(16, Math.round(value / 16) * 16)
}

export function parseImageDimensions(value: string): ImageDimensions | null {
  const match = /^([1-9]\d*)[xX]([1-9]\d*)$/.exec(value.trim())
  if (!match) return null
  const width = Number(match[1])
  const height = Number(match[2])
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return null
  return { width, height }
}

export function normalizeImageSize(value: string): string | null {
  const trimmed = value.trim()
  if (trimmed.toLowerCase() === 'auto') return 'auto'
  if (trimmed === '1K' || trimmed === '2K' || trimmed === '4K') {
    const edge = TIER_EDGE[trimmed]
    return `${edge}x${edge}`
  }
  const parsed = parseImageDimensions(trimmed)
  if (!parsed) return null
  if (parsed.width > MAX_EDGE || parsed.height > MAX_EDGE || parsed.width * parsed.height > MAX_PIXELS) {
    return null
  }
  return `${parsed.width}x${parsed.height}`
}

export function inferImageResolution(value: string): ImageResolution {
  const dimensions = parseImageDimensions(value)
  if (!dimensions) return value.trim().toLowerCase() === 'auto' ? 'auto' : 'custom'
  if (dimensions.width !== dimensions.height) return 'custom'
  for (const [tier, edge] of Object.entries(TIER_EDGE)) {
    if (dimensions.width === edge) return tier as ImageResolution
  }
  return 'custom'
}

export function dimensionsForRatio(
  ratio: ImageRatio,
  resolution: Exclude<ImageResolution, 'auto' | 'custom'>,
  aligned = true,
): ImageDimensions {
  const edge = TIER_EDGE[resolution]
  const scale = edge / Math.max(ratio.width, ratio.height)
  const rawWidth = Math.max(1, Math.round(ratio.width * scale))
  const rawHeight = Math.max(1, Math.round(ratio.height * scale))
  return {
    width: aligned ? alignImageEdge(rawWidth) : rawWidth,
    height: aligned ? alignImageEdge(rawHeight) : rawHeight,
  }
}
