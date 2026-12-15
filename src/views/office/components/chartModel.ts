// 图表几何：把 SlideChartElement 换算成矩形/折线/扇形/文字，Konva 和 SVG 共用。
import type { SlideChartElement } from '../../../types/office'

export const CHART_PALETTE = [
  '#4472c4',
  '#ed7d31',
  '#a5a5a5',
  '#ffc000',
  '#5b9bd5',
  '#70ad47',
]

export interface ChartRect {
  x: number
  y: number
  width: number
  height: number
  fill: string
}

export interface ChartLine {
  points: number[]
  stroke: string
  strokeWidth: number
  dash?: number[]
}

export interface ChartDot {
  x: number
  y: number
  radius: number
  fill: string
}

export interface ChartText {
  x: number
  y: number
  width?: number
  text: string
  fontSize: number
  fill: string
  align?: 'left' | 'center' | 'right'
  bold?: boolean
}

export interface ChartWedge {
  x: number
  y: number
  radius: number
  /** 扇形角度（度） */
  angle: number
  /** 起始旋转角（度，0 = 3 点钟方向） */
  rotation: number
  fill: string
}

export interface ChartLayout {
  width: number
  height: number
  background: ChartRect
  grid: ChartLine[]
  bars: ChartRect[]
  seriesLines: ChartLine[]
  dots: ChartDot[]
  wedges: ChartWedge[]
  texts: ChartText[]
  legendSwatches: ChartRect[]
}

function paletteOf(chart: SlideChartElement): string[] {
  return chart.colors && chart.colors.length > 0 ? chart.colors : CHART_PALETTE
}

function legendItems(
  labels: string[],
  palette: string[],
  top: number,
  fontSize: number,
  textColor: string,
  swatches: ChartRect[],
  texts: ChartText[],
): void {
  let x = 12
  labels.forEach((label, index) => {
    swatches.push({ x, y: top + 4, width: 9, height: 9, fill: palette[index % palette.length] })
    texts.push({
      x: x + 12,
      y: top + 2,
      text: label,
      fontSize: Math.max(9, fontSize - 1),
      fill: textColor,
    })
    x += 12 + label.length * (fontSize - 1) * 0.9 + 16
  })
}

export function chartLayout(chart: SlideChartElement): ChartLayout {
  const width = Math.max(160, chart.width)
  const height = Math.max(120, chart.height)
  const fontSize = chart.fontSize ?? 12
  const textColor = chart.textColor ?? '#1f2328'
  const axisColor = chart.axisColor ?? '#8a8f99'
  const palette = paletteOf(chart)
  const background: ChartRect = {
    x: 0,
    y: 0,
    width,
    height,
    fill: chart.background ?? '#ffffff',
  }
  const titleHeight = chart.title?.trim() ? fontSize + 12 : 0
  const legendVisible = chart.legend !== false
  const legendHeight = legendVisible ? fontSize + 8 : 0
  const texts: ChartText[] = []
  const legendSwatches: ChartRect[] = []

  if (chart.title?.trim()) {
    texts.push({
      x: 12,
      y: 6,
      width: width - 24,
      text: chart.title.trim(),
      fontSize: fontSize + 4,
      fill: textColor,
      bold: true,
    })
  }

  const plot = {
    left: 46,
    top: titleHeight + legendHeight + 8,
    width: Math.max(40, width - 62),
    height: Math.max(40, height - (titleHeight + legendHeight + 8) - 28),
  }

  if (chart.kind === 'pie') {
    const values = chart.series[0]?.values ?? []
    const total = values.reduce((sum, value) => sum + Math.max(0, Number(value) || 0), 0)
    const radius = Math.max(24, Math.min(plot.width, plot.height) / 2 - 4)
    const cx = width / 2
    const cy = plot.top + plot.height / 2
    const wedges: ChartWedge[] = []
    const positive = values
      .map((value, index) => ({ value: Math.max(0, Number(value) || 0), index }))
      .filter((item) => item.value > 0)
    let cursor = -90
    positive.forEach((item, order) => {
      const angle = total > 0 ? (item.value / total) * 360 : 0
      const finalAngle =
        order === positive.length - 1 ? 360 - (cursor + 90) : angle
      if (finalAngle > 0) {
        wedges.push({
          x: cx,
          y: cy,
          radius,
          angle: Math.min(359.99, finalAngle),
          rotation: cursor,
          fill: palette[item.index % palette.length],
        })
      }
      cursor += angle
    })
    if (legendVisible) {
      const legendLabels =
        chart.showValues && total > 0
          ? chart.categories.map((category, index) => {
              const value = Math.max(0, Number(values[index]) || 0)
              return `${category} ${Math.round((value / total) * 100)}%`
            })
          : chart.categories
      legendItems(
        legendLabels,
        palette,
        titleHeight,
        fontSize,
        textColor,
        legendSwatches,
        texts,
      )
    }
    return {
      width,
      height,
      background,
      grid: [],
      bars: [],
      seriesLines: [],
      dots: [],
      wedges,
      texts,
      legendSwatches,
    }
  }

  // 柱状 / 折线
  const categories = chart.categories.length > 0 ? chart.categories : ['1']
  const groupWidth = plot.width / categories.length
  const stacked = chart.kind === 'bar' && chart.stacked === true
  const totals = categories.map((_, index) =>
    chart.series.reduce(
      (sum, series) => sum + Math.max(0, Number(series.values[index]) || 0),
      0,
    ),
  )
  const maxValue = stacked
    ? Math.max(0, ...totals)
    : Math.max(
        0,
        ...chart.series.flatMap((series) =>
          series.values.map((value) => Math.max(0, Number(value) || 0)),
        ),
      )
  const TICKS = 5
  const niceStep = (raw: number): number => {
    if (!(raw > 0)) return 1
    const exponent = 10 ** Math.floor(Math.log10(raw))
    const fraction = raw / exponent
    const nice =
      fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10
    return nice * exponent
  }
  const step = maxValue > 0 ? niceStep(maxValue / TICKS) : 1
  const yMax = step * TICKS
  const formatValue = (value: number) =>
    Number.isInteger(value) ? String(Math.round(value)) : value.toFixed(1)
  const grid: ChartLine[] = []
  for (let tick = 0; tick <= TICKS; tick += 1) {
    const value = step * tick
    const y = plot.top + plot.height - (value / yMax) * plot.height
    grid.push({
      points: [plot.left, y, plot.left + plot.width, y],
      stroke: axisColor,
      strokeWidth: tick === 0 ? 1.2 : 0.6,
      dash: tick === 0 ? undefined : [3, 4],
    })
    texts.push({
      x: 4,
      y: y - fontSize * 0.6,
      width: plot.left - 8,
      text: Number.isInteger(step) ? String(Math.round(value)) : value.toFixed(1),
      fontSize: Math.max(9, fontSize - 1),
      fill: axisColor,
      align: 'right',
    })
  }
  grid.push({
    points: [plot.left, plot.top, plot.left, plot.top + plot.height],
    stroke: axisColor,
    strokeWidth: 1.2,
  })

  categories.forEach((category, index) => {
    texts.push({
      x: plot.left + groupWidth * index,
      y: plot.top + plot.height + 6,
      width: groupWidth,
      text: category,
      fontSize: Math.max(9, fontSize - 1),
      fill: axisColor,
      align: 'center',
    })
  })

  const bars: ChartRect[] = []
  const seriesLines: ChartLine[] = []
  const dots: ChartDot[] = []
  const seriesCount = Math.max(1, chart.series.length)

  if (stacked) {
    const inner = groupWidth * 0.54
    const cumulative = categories.map(() => 0)
    chart.series.forEach((series, seriesIndex) => {
      const color = palette[seriesIndex % palette.length]
      series.values.forEach((rawValue, categoryIndex) => {
        const value = Math.max(0, Number(rawValue) || 0)
        const barHeight = (value / yMax) * plot.height
        const x = plot.left + groupWidth * categoryIndex + (groupWidth - inner) / 2
        const y = plot.top + plot.height - cumulative[categoryIndex] - barHeight
        bars.push({
          x,
          y,
          width: Math.max(1, inner),
          height: Math.max(0.5, barHeight),
          fill: color,
        })
        cumulative[categoryIndex] += barHeight
      })
    })
    if (chart.showValues) {
      totals.forEach((total, categoryIndex) => {
        const barHeight = (total / yMax) * plot.height
        texts.push({
          x: plot.left + groupWidth * categoryIndex,
          y: plot.top + plot.height - barHeight - fontSize - 2,
          width: groupWidth,
          text: formatValue(total),
          fontSize: Math.max(9, fontSize - 2),
          fill: textColor,
          align: 'center',
        })
      })
    }
  } else {
    chart.series.forEach((series, seriesIndex) => {
      const color = palette[seriesIndex % palette.length]
      if (chart.kind === 'bar') {
        const inner = groupWidth * 0.68
        const barWidth = inner / seriesCount
        series.values.forEach((rawValue, categoryIndex) => {
          const value = Math.max(0, Number(rawValue) || 0)
          const barHeight = (value / yMax) * plot.height
          const x =
            plot.left +
            groupWidth * categoryIndex +
            (groupWidth - inner) / 2 +
            barWidth * seriesIndex
          const y = plot.top + plot.height - barHeight
          bars.push({
            x,
            y,
            width: Math.max(1, barWidth - 2),
            height: Math.max(0.5, barHeight),
            fill: color,
          })
          if (chart.showValues) {
            texts.push({
              x: x - 6,
              y: y - fontSize - 1,
              width: Math.max(barWidth + 12, 32),
              text: formatValue(value),
              fontSize: Math.max(9, fontSize - 2),
              fill: textColor,
              align: 'center',
            })
          }
        })
      } else {
        const points: number[] = []
        series.values.forEach((rawValue, categoryIndex) => {
          const value = Math.max(0, Number(rawValue) || 0)
          const x = plot.left + groupWidth * (categoryIndex + 0.5)
          const y = plot.top + plot.height - (value / yMax) * plot.height
          points.push(x, y)
          dots.push({ x, y, radius: 3, fill: color })
          if (chart.showValues) {
            texts.push({
              x: x - 20,
              y: y - fontSize - 4,
              width: 40,
              text: formatValue(value),
              fontSize: Math.max(9, fontSize - 2),
              fill: color,
              align: 'center',
            })
          }
        })
        if (points.length >= 4) {
          seriesLines.push({ points, stroke: color, strokeWidth: 2.4 })
        }
      }
    })
  }

  if (legendVisible) {
    legendItems(
      chart.series.map((series) => series.name),
      palette,
      titleHeight,
      fontSize,
      textColor,
      legendSwatches,
      texts,
    )
  }

  return {
    width,
    height,
    background,
    grid,
    bars,
    seriesLines,
    dots,
    wedges: [],
    texts,
    legendSwatches,
  }
}
