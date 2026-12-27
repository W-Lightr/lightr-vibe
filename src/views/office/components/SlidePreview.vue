<script setup lang="ts">
// 幻灯片缩略预览：按 960×540 逻辑坐标等比缩放文本。
// 用于左侧缩略图和放映模式，和主画布（Konva）保持同一套内容。
import { computed } from 'vue'
import type { SlideChartElement, SlideImageElement, SlidePage, SlideShapeElement, SlideSmartArtElement, SlideTableElement } from '../../../types/office'
import { orderedAssets } from './slideAssets'
import ChartSvg from './ChartSvg.vue'
import SmartArtSvg from './SmartArtSvg.vue'

const props = defineProps<{ slide: SlidePage; width: number }>()

const scale = computed(() => props.width / 960)
const height = computed(() => 540 * scale.value)
const assets = computed(() => orderedAssets(props.slide))

function asShape(asset: { item: unknown }): SlideShapeElement {
  return asset.item as SlideShapeElement
}

function asImage(asset: { item: unknown }): SlideImageElement {
  return asset.item as SlideImageElement
}

function asTable(asset: { item: unknown }): SlideTableElement {
  return asset.item as SlideTableElement
}

function asChart(asset: { item: unknown }): SlideChartElement {
  return asset.item as SlideChartElement
}

function asSmartArt(asset: { item: unknown }): SlideSmartArtElement {
  return asset.item as SlideSmartArtElement
}

function tableStyle(table: SlideTableElement) {
  return {
    left: `${table.x * scale.value}px`,
    top: `${table.y * scale.value}px`,
    width: `${table.width * scale.value}px`,
    height: `${table.height * scale.value}px`,
  }
}

function tableCellStyle(table: SlideTableElement, rowIndex: number) {
  const isHeader = Boolean(table.header) && rowIndex === 0
  return {
    background: isHeader ? table.headerFill ?? '#eef1f6' : table.fill ?? '#ffffff',
    color: isHeader
      ? table.headerTextColor ?? table.textColor ?? '#1f2328'
      : table.textColor ?? '#1f2328',
    border: `${Math.max(1, scale.value)}px solid ${table.borderColor ?? '#d5dae1'}`,
    fontSize: `${(table.fontSize ?? 14) * scale.value}px`,
    fontWeight: isHeader ? '700' : '400',
    padding: `${Math.max(1, 4 * scale.value)}px ${Math.max(1, 6 * scale.value)}px`,
  }
}

function elementStyle(element: SlidePage['elements'][number]) {
  return {
    left: `${element.x * scale.value}px`,
    top: `${element.y * scale.value}px`,
    width: `${element.width * scale.value}px`,
    fontSize: `${element.fontSize * scale.value}px`,
    color: element.fill,
    fontFamily: element.fontFamily || 'Arial, "Noto Sans SC", sans-serif',
    fontWeight: element.bold ? '700' : '400',
    fontStyle: element.italic ? 'italic' : 'normal',
    textDecoration: element.underline ? 'underline' : 'none',
    textAlign: element.align ?? 'left',
  }
}

function shapeStyle(shape: SlideShapeElement) {
  if (shape.kind === 'line') {
    return {
      left: `${shape.x * scale.value}px`,
      top: `${(shape.y + shape.height / 2) * scale.value}px`,
      width: `${shape.width * scale.value}px`,
      height: `${Math.max(1, shape.strokeWidth ?? 2) * scale.value}px`,
      opacity: shape.opacity ?? 1,
      background: shape.stroke || shape.fill,
    }
  }
  return {
    left: `${shape.x * scale.value}px`,
    top: `${shape.y * scale.value}px`,
    width: `${shape.width * scale.value}px`,
    height: `${shape.height * scale.value}px`,
    opacity: shape.opacity ?? 1,
    background: shape.fill,
    border: shape.stroke ? `${Math.max(1, shape.strokeWidth ?? 1) * scale.value}px solid ${shape.stroke}` : 'none',
    borderRadius:
      shape.kind === 'ellipse'
        ? '50%'
        : shape.kind === 'roundRect'
          ? `${(shape.radius ?? 12) * scale.value}px`
          : '0',
  }
}
</script>

<template>
  <div
    class="slide-preview"
    :style="{ width: `${width}px`, height: `${height}px`, background: slide.background || '#ffffff' }"
  >
    <template v-for="asset in assets" :key="`${asset.kind}:${asset.item.id}`">
      <div
        v-if="asset.kind === 'shape'"
        class="preview-shape"
        :style="shapeStyle(asShape(asset))"
      />
      <img
        v-else-if="asset.kind === 'image'"
        class="preview-image"
        :src="asImage(asset).src"
        alt=""
        :style="{
          left: `${asImage(asset).x * scale}px`,
          top: `${asImage(asset).y * scale}px`,
          width: `${asImage(asset).width * scale}px`,
          height: `${asImage(asset).height * scale}px`,
          opacity: asImage(asset).opacity ?? 1,
          objectFit: asImage(asset).fit === 'contain' ? 'contain' : 'cover',
        }"
      />
      <div v-else-if="asset.kind === 'table'" class="preview-table" :style="tableStyle(asTable(asset))">
        <table>
          <tbody>
            <tr v-for="(row, rowIndex) in asTable(asset).cells" :key="rowIndex">
              <td
                v-for="(cell, colIndex) in row"
                :key="colIndex"
                :style="tableCellStyle(asTable(asset), rowIndex)"
              >
                {{ cell }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div
        v-else-if="asset.kind === 'chart'"
        class="preview-chart"
        :style="{
          left: `${asChart(asset).x * scale}px`,
          top: `${asChart(asset).y * scale}px`,
          width: `${asChart(asset).width * scale}px`,
          height: `${asChart(asset).height * scale}px`,
        }"
      >
        <ChartSvg :chart="asChart(asset)" />
      </div>
      <div
        v-else
        class="preview-smartart"
        :style="{
          left: `${asSmartArt(asset).x * scale}px`,
          top: `${asSmartArt(asset).y * scale}px`,
          width: `${asSmartArt(asset).width * scale}px`,
          height: `${asSmartArt(asset).height * scale}px`,
        }"
      >
        <SmartArtSvg :element="asSmartArt(asset)" />
      </div>
    </template>
    <div
      v-for="element in slide.elements"
      :key="element.id"
      class="preview-text"
      :style="elementStyle(element)"
    >
      {{ element.text }}
    </div>
  </div>
</template>

<style scoped>
.slide-preview {
  position: relative;
  overflow: hidden;
  border-radius: 2px;
}

.preview-shape {
  position: absolute;
  pointer-events: none;
}

.preview-image {
  position: absolute;
  object-fit: cover;
  pointer-events: none;
}

.preview-table {
  position: absolute;
  overflow: hidden;
  pointer-events: none;
}

.preview-table table {
  width: 100%;
  height: 100%;
  table-layout: fixed;
  border-collapse: collapse;
}

.preview-table td {
  overflow: hidden;
  vertical-align: middle;
  line-height: 1.2;
  word-break: break-word;
}

.preview-chart {
  position: absolute;
  pointer-events: none;
}

.preview-smartart {
  position: absolute;
  pointer-events: none;
}

.preview-text {
  position: absolute;
  line-height: 1.25;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
