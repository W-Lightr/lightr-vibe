// 幻灯片素材顺序：形状、图片、表格、图表共用一条 layerOrder，支持跨类型上移/下移。
import type {
  SlideChartElement,
  SlideImageElement,
  SlidePage,
  SlideShapeElement,
  SlideTableElement,
} from '../../../types/office'

export interface SlideAsset {
  kind: 'shape' | 'image' | 'table' | 'chart'
  item: SlideShapeElement | SlideImageElement | SlideTableElement | SlideChartElement
}

/**
 * 按 layerOrder 还原绘制顺序；旧页面没有 layerOrder 时默认「形状 → 图片 → 表格」。
 * layerOrder 里不存在的素材追加在末尾，避免删增后素材消失。
 */
export function orderedAssets(slide: SlidePage | null | undefined): SlideAsset[] {
  if (!slide) return []
  const shapes = new Map((slide.shapes ?? []).map((shape) => [shape.id, shape]))
  const images = new Map((slide.images ?? []).map((image) => [image.id, image]))
  const tables = new Map((slide.tables ?? []).map((table) => [table.id, table]))
  const charts = new Map((slide.charts ?? []).map((chart) => [chart.id, chart]))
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
      continue
    }
    const table = tables.get(id)
    if (table && !seen.has(id)) {
      result.push({ kind: 'table', item: table })
      seen.add(id)
      continue
    }
    const chart = charts.get(id)
    if (chart && !seen.has(id)) {
      result.push({ kind: 'chart', item: chart })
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
  for (const table of slide.tables ?? []) {
    if (!seen.has(table.id)) {
      result.push({ kind: 'table', item: table })
      seen.add(table.id)
    }
  }
  for (const chart of slide.charts ?? []) {
    if (!seen.has(chart.id)) {
      result.push({ kind: 'chart', item: chart })
      seen.add(chart.id)
    }
  }
  return result
}

/** 当前所有素材 id 的绘制顺序，用于写回 SlidePage.layerOrder */
export function layerOrderOf(slide: SlidePage | null | undefined): string[] {
  return orderedAssets(slide).map((asset) => asset.item.id)
}
