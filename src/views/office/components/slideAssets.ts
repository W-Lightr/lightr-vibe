// 幻灯片素材顺序：形状和图片共用一条 layerOrder，支持跨类型上移/下移。
import type { SlideImageElement, SlidePage, SlideShapeElement } from '../../../types/office'

export interface SlideAsset {
  kind: 'shape' | 'image'
  item: SlideShapeElement | SlideImageElement
}

/**
 * 按 layerOrder 还原绘制顺序；旧页面没有 layerOrder 时默认「形状在下、图片在上」。
 * layerOrder 里不存在的素材追加在末尾，避免删增后素材消失。
 */
export function orderedAssets(slide: SlidePage | null | undefined): SlideAsset[] {
  if (!slide) return []
  const shapes = new Map((slide.shapes ?? []).map((shape) => [shape.id, shape]))
  const images = new Map((slide.images ?? []).map((image) => [image.id, image]))
  const result: SlideAsset[] = []
  const seen = new Set<string>()
  for (const id of slide.layerOrder ?? []) {
    const shape = shapes.get(id)
    if (shape && !seen.has(id)) {
      result.push({ kind: 'shape', item: shape })
      seen.add(id)
      continue
    }
    const image = images.get(id)
    if (image && !seen.has(id)) {
      result.push({ kind: 'image', item: image })
      seen.add(id)
    }
  }
  for (const shape of slide.shapes ?? []) {
    if (!seen.has(shape.id)) {
      result.push({ kind: 'shape', item: shape })
      seen.add(shape.id)
    }
  }
  for (const image of slide.images ?? []) {
    if (!seen.has(image.id)) {
      result.push({ kind: 'image', item: image })
      seen.add(image.id)
    }
  }
  return result
}

/** 当前所有素材 id 的绘制顺序，用于写回 SlidePage.layerOrder */
export function layerOrderOf(slide: SlidePage | null | undefined): string[] {
  return orderedAssets(slide).map((asset) => asset.item.id)
}
