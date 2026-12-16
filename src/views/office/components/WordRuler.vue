<script setup lang="ts">
// 水平标尺：按 GenOffice Ruler.tsx 的刻度规则（英寸 majors、半英寸 mid、1/8 英寸 minor）。
// 左/右边距色块可拖动，实时改页边距；缩进滑块由段落 indent 属性驱动（只读展示）。
import { computed, ref } from 'vue'
import { twipsToPx } from '../../../services/officeDocx'
import type { PageSetup } from '../../../types/office'

const props = defineProps<{ setup: PageSetup; indent: number }>()
const emit = defineEmits<{ 'update:setup': [setup: PageSetup] }>()

const RULER_INCH = 1440
const MIN_BODY = 1440

const pageWidthPx = computed(() => twipsToPx(props.setup.widthTwips))
const leftPx = computed(() => twipsToPx(props.setup.marginLeft))
const rightPx = computed(() => twipsToPx(props.setup.marginRight))
/** 正文区起点相对标尺左端：居中页在纸上留出 (pageWidth - paperWidth)/2 */
const contentLeftPx = computed(() => leftPx.value)
const contentWidthPx = computed(() => Math.max(0, pageWidthPx.value - leftPx.value - rightPx.value))

const ticks = computed(() => {
  const out: { px: number; kind: 'num' | 'mid' | 'minor'; label?: string }[] = []
  const origin = props.setup.marginLeft
  for (let k = 1; k * 180 + origin < props.setup.widthTwips; k += 1) {
    const pos = origin + k * 180
    const inInches = (pos - origin) / RULER_INCH
    const kind = k % 8 === 0 ? 'num' : k % 4 === 0 ? 'mid' : 'minor'
    out.push({
      px: twipsToPx(pos),
      kind,
      label: kind === 'num' ? String(Math.round(inInches)) : undefined,
    })
  }
  return out
})

const dragging = ref<'left' | 'right' | null>(null)

function startDrag(side: 'left' | 'right', event: PointerEvent): void {
  dragging.value = side
  ;(event.target as HTMLElement).setPointerCapture(event.pointerId)
  event.preventDefault()
}

function onDrag(event: PointerEvent): void {
  if (!dragging.value) return
  const host = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const x = event.clientX - host.left
  const next = { ...props.setup }
  if (dragging.value === 'left') {
    const max = next.widthTwips - next.marginRight - MIN_BODY
    next.marginLeft = Math.max(0, Math.min(max, Math.round((x / host.width) * next.widthTwips / 60) * 60))
  } else {
    const max = next.widthTwips - next.marginLeft - MIN_BODY
    next.marginRight = Math.max(0, Math.min(max, Math.round(((host.width - x) / host.width) * next.widthTwips / 60) * 60))
  }
  emit('update:setup', next)
}

function stopDrag(): void {
  dragging.value = null
}
</script>

<template>
  <div class="ruler-bar">
    <div
      class="ruler"
      :style="{ width: `${pageWidthPx}px` }"
      @pointermove="onDrag"
      @pointerup="stopDrag"
      @pointercancel="stopDrag"
    >
      <!-- 页边距阴影区 -->
      <div class="ruler-zone" :style="{ left: 0, width: `${leftPx}px` }" />
      <div class="ruler-zone" :style="{ left: `${pageWidthPx - rightPx}px`, width: `${rightPx}px` }" />
      <!-- 刻度：数字从正文区起点往两侧计数（与 Word 一致：正文区左端 = 0） -->
      <span
        v-for="(tick, index) in ticks"
        :key="index"
        class="ruler-tick"
        :class="{ 'ruler-tick-mid': tick.kind === 'mid', 'ruler-tick-num': tick.kind === 'num' }"
        :style="{ left: `${tick.px}px` }"
      >
        <span v-if="tick.kind === 'num'" class="ruler-num">{{ tick.label }}</span>
      </span>
      <!-- 缩进滑块（来自段落 indent 属性，位置只是提示） -->
      <span
        v-if="indent > 0"
        class="ruler-ind"
        :style="{ left: `${contentLeftPx + Math.min(indent * 24, contentWidthPx - 8)}px` }"
        title="左缩进"
      />
      <!-- 边距拖柄 -->
      <span
        class="ruler-handle"
        :style="{ left: `${leftPx - 3}px` }"
        title="拖动调整左边距"
        @pointerdown="startDrag('left', $event)"
      />
      <span
        class="ruler-handle"
        :style="{ left: `${pageWidthPx - rightPx - 3}px` }"
        title="拖动调整右边距"
        @pointerdown="startDrag('right', $event)"
      />
    </div>
  </div>
</template>

<style scoped>
.ruler-bar {
  display: flex;
  flex-shrink: 0;
  overflow: hidden;
  background: light-dark(#e6e6e6, var(--color-surface-panel));
  padding: 3px 6px 0;
}

.ruler {
  position: relative;
  height: 20px;
  margin: 0 auto 6px;
  border: 1px solid light-dark(#d6d6d6, var(--color-line-strong));
  border-radius: 2px;
  background: light-dark(#f3f2f1, var(--color-surface-panel));
  overflow: hidden;
  font-size: 9px;
  color: light-dark(#666, var(--color-neutral-600));
  user-select: none;
}

.ruler-zone {
  position: absolute;
  top: 0;
  bottom: 0;
  background: rgb(0 0 0 / 6%);
}

.ruler-tick {
  position: absolute;
  bottom: 0;
  width: 1px;
  height: 4px;
  background: light-dark(#999, var(--color-neutral-400));
}

.ruler-tick-mid {
  height: 7px;
}

.ruler-tick-num {
  height: 10px;
}

.ruler-num {
  position: absolute;
  top: -1px;
  left: 2px;
  white-space: nowrap;
}

.ruler-ind {
  position: absolute;
  top: 0;
  width: 0;
  height: 0;
  border-left: 5px solid transparent;
  border-right: 5px solid transparent;
  border-top: 6px solid light-dark(#185abd, var(--color-blue-300));
  transform: translateX(-5px);
}

.ruler-handle {
  position: absolute;
  top: 0;
  bottom: 0;
  z-index: 2;
  width: 6px;
  cursor: ew-resize;
  background: rgb(24 90 189 / 45%);
}

.ruler-handle:hover {
  background: #185abd;
}
</style>
