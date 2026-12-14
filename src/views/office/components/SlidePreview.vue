<script setup lang="ts">
// 幻灯片缩略预览：按 960×540 逻辑坐标等比缩放文本。
// 用于左侧缩略图和放映模式，和主画布（Konva）保持同一套内容。
import { computed } from 'vue'
import type { SlideImageElement, SlidePage, SlideShapeElement } from '../../../types/office'
import { orderedAssets } from './slideAssets'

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
        v-else
        class="preview-image"
        :src="asImage(asset).src"
        alt=""
        :style="{
          left: `${asset.item.x * scale}px`,
          top: `${asset.item.y * scale}px`,
          width: `${asset.item.width * scale}px`,
          height: `${asset.item.height * scale}px`,
          opacity: asset.item.opacity ?? 1,
        }"
      />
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

.preview-text {
  position: absolute;
  line-height: 1.25;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
