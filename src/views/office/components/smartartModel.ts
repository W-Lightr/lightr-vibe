// SmartArt 几何：流程 / 循环 / 层级 / 列表，Konva 与 SVG 共用。
import type { SlideSmartArtElement } from '../../../types/office'
import { CHART_PALETTE } from './chartModel.ts'

export interface SmartArtRect {
  x: number
  y: number
  width: number
  height: number
  radius: number
  fill: string
  stroke?: string
  strokeWidth?: number
}

export interface SmartArtText {
  x: number
  y: number
  width: number
  text: string
  fontSize: number
  fill: string
  bold?: boolean
  align?: 'left' | 'center' | 'right'
  height?: number
}

export interface SmartArtLine {
  points: number[]
  stroke: string
  strokeWidth: number
  dash?: number[]
}

export interface SmartArtLayout {
  rects: SmartArtRect[]
  texts: SmartArtText[]
  lines: SmartArtLine[]
}

function paletteOf(element: SlideSmartArtElement): string[] {
  return element.colors && element.colors.length > 0 ? element.colors : CHART_PALETTE
}

export function smartartLayout(element: SlideSmartArtElement): SmartArtLayout {
  const width = Math.max(120, element.width)
  const height = Math.max(80, element.height)
  const nodes = element.nodes.slice(0, 6)
  const palette = paletteOf(element)
  const fontSize = element.fontSize ?? 14
  const darkText = '#1f2328'
  const lightText = element.textColor ?? '#ffffff'
  const rects: SmartArtRect[] = []
  const texts: SmartArtText[] = []
  const lines: SmartArtLine[] = []

  const pushNodeText = (
    node: { title: string; desc?: string },
    x: number,
    y: number,
    w: number,
    h: number,
    color: string,
    center: boolean,
  ) => {
    const hasDesc = Boolean(node.desc?.trim())
    const titleSize = fontSize
    const descSize = Math.max(9, fontSize - 3)
    const blockHeight = hasDesc ? titleSize + 4 + descSize : titleSize
    const top = y + Math.max(4, (h - blockHeight) / 2)
    texts.push({
      x: x + 6,
      y: top,
      width: Math.max(10, w - 12),
      text: node.title,
      fontSize: titleSize,
      fill: color,
      bold: true,
      align: center ? 'center' : 'left',
    })
    if (hasDesc) {
      texts.push({
        x: x + 6,
        y: top + titleSize + 4,
        width: Math.max(10, w - 12),
        text: node.desc!.trim(),
        fontSize: descSize,
        fill: color,
        align: center ? 'center' : 'left',
      })
    }
  }

  if (element.kind === 'list') {
    const gap = 10
    const rowHeight = Math.max(36, (height - gap * Math.max(0, nodes.length - 1)) / Math.max(1, nodes.length))
    nodes.forEach((node, index) => {
      const y = index * (rowHeight + gap)
      rects.push({
        x: 0,
        y,
        width,
        height: rowHeight,
        radius: 8,
        fill: '#ffffff',
        stroke: '#e3e6ea',
        strokeWidth: 1,
      })
      rects.push({
        x: 0,
        y,
        width: 6,
        height: rowHeight,
        radius: 3,
        fill: palette[index % palette.length],
      })
      pushNodeText(node, 14, y, width - 20, rowHeight, darkText, false)
    })
  } else if (element.kind === 'hierarchy') {
    const topWidth = Math.min(width * 0.55, 280)
    const topHeight = Math.min(64, height * 0.32)
    const topX = (width - topWidth) / 2
    rects.push({
      x: topX,
      y: 0,
      width: topWidth,
      height: topHeight,
      radius: 8,
      fill: palette[0],
    })
    pushNodeText(nodes[0] ?? { title: '主题' }, topX, 0, topWidth, topHeight, lightText, true)

    const children = nodes.slice(1)
    if (children.length > 0) {
      const gap = 14
      const childWidth = (width - gap * (children.length - 1)) / children.length
      const childHeight = Math.min(72, Math.max(48, height - topHeight - 22))
      const childY = height - childHeight
      const busY = topHeight + 11
      const centerX = width / 2
      lines.push({
        points: [centerX, topHeight, centerX, busY],
        stroke: '#c8cdd4',
        strokeWidth: 1.5,
      })
      children.forEach((node, index) => {
        const x = index * (childWidth + gap)
        const childCenter = x + childWidth / 2
        lines.push({
          points: [childCenter, busY, childCenter, childY],
          stroke: '#c8cdd4',
          strokeWidth: 1.5,
        })
        rects.push({
          x,
          y: childY,
          width: childWidth,
          height: childHeight,
          radius: 8,
          fill: palette[(index + 1) % palette.length],
        })
        pushNodeText(node, x, childY, childWidth, childHeight, lightText, true)
      })
      if (children.length > 1) {
        lines.push({
          points: [
            childWidth / 2,
            busY,
            (children.length - 1) * (childWidth + gap) + childWidth / 2,
            busY,
          ],
          stroke: '#c8cdd4',
          strokeWidth: 1.5,
        })
      }
    }
  } else if (element.kind === 'cycle') {
    const count = Math.max(2, nodes.length)
    const cx = width / 2
    const cy = height / 2
    const rx = width * 0.32
    const ry = height * 0.3
    const boxWidth = Math.min(width * 0.28, 150)
    const boxHeight = Math.min(64, height * 0.26)
    const points: number[] = []
    nodes.forEach((node, index) => {
      const angle = (-90 + (360 / count) * index) * (Math.PI / 180)
      const x = cx + rx * Math.cos(angle) - boxWidth / 2
      const y = cy + ry * Math.sin(angle) - boxHeight / 2
      points.push(cx + rx * Math.cos(angle), cy + ry * Math.sin(angle))
      rects.push({
        x,
        y,
        width: boxWidth,
        height: boxHeight,
        radius: 10,
        fill: palette[index % palette.length],
      })
      pushNodeText(node, x, y, boxWidth, boxHeight, lightText, true)
    })
    for (let index = 0; index < points.length; index += 2) {
      const next = (index + 2) % points.length
      lines.push({
        points: [points[index], points[index + 1], points[next], points[next + 1]],
        stroke: '#c8cdd4',
        strokeWidth: 1.4,
        dash: [4, 4],
      })
    }
    texts.push({
      x: cx - 40,
      y: cy - fontSize * 0.7,
      width: 80,
      text: '循环',
      fontSize: fontSize + 2,
      fill: darkText,
      bold: true,
      align: 'center',
    })
  } else {
    // process
    const count = Math.max(1, nodes.length)
    const gap = Math.min(22, width * 0.04)
    const boxWidth = Math.max(60, (width - gap * (count - 1)) / count)
    const boxHeight = Math.min(92, Math.max(56, height * 0.52))
    const y = (height - boxHeight) / 2
    nodes.forEach((node, index) => {
      const x = index * (boxWidth + gap)
      rects.push({
        x,
        y,
        width: boxWidth,
        height: boxHeight,
        radius: 10,
        fill: palette[index % palette.length],
      })
      pushNodeText(node, x, y, boxWidth, boxHeight, lightText, true)
      if (index < count - 1) {
        const arrowX = x + boxWidth + 3
        const midY = y + boxHeight / 2
        lines.push({
          points: [arrowX, midY, arrowX + gap - 6, midY],
          stroke: '#8a8f99',
          strokeWidth: 1.8,
        })
        lines.push({
          points: [arrowX + gap - 10, midY - 4, arrowX + gap - 6, midY, arrowX + gap - 10, midY + 4],
          stroke: '#8a8f99',
          strokeWidth: 1.8,
        })
      }
    })
  }

  return { rects, texts, lines }
}
