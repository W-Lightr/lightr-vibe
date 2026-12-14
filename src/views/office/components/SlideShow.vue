<script setup lang="ts">
// 幻灯片放映：黑底全屏 + 16:9 预览，方向键/空格翻页，Esc 退出。
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ChevronLeft, ChevronRight, X } from 'lucide-vue-next'
import type { SlidePage } from '../../../types/office'
import SlidePreview from './SlidePreview.vue'

const props = defineProps<{ slides: SlidePage[]; startIndex: number }>()
const emit = defineEmits<{ close: [] }>()

const index = ref(Math.min(Math.max(0, props.startIndex), Math.max(0, props.slides.length - 1)))
const viewport = ref({ width: window.innerWidth, height: window.innerHeight })

const slideWidth = computed(() =>
  Math.min(viewport.value.width * 0.9, viewport.value.height * 0.8 * (16 / 9)),
)

const current = computed(() => props.slides[index.value])

function prev(): void {
  if (index.value > 0) index.value -= 1
}

function next(): void {
  if (index.value < props.slides.length - 1) index.value += 1
  else emit('close')
}

function onResize(): void {
  viewport.value = { width: window.innerWidth, height: window.innerHeight }
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    emit('close')
    return
  }
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown' || event.key === ' ') {
    event.preventDefault()
    next()
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
    event.preventDefault()
    prev()
  }
}

onMounted(() => {
  window.addEventListener('resize', onResize)
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', onResize)
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <div class="slideshow" @click.self="emit('close')">
    <button class="show-close" title="结束放映 (Esc)" @click="emit('close')">
      <X class="h-4 w-4" />
    </button>

    <button class="show-nav left" :disabled="index === 0" title="上一页" @click.stop="prev">
      <ChevronLeft class="h-5 w-5" />
    </button>

    <div v-if="current" class="show-stage" @click.stop="next">
      <SlidePreview :slide="current" :width="slideWidth" />
    </div>

    <button
      class="show-nav right"
      :disabled="index >= slides.length - 1"
      title="下一页"
      @click.stop="next"
    >
      <ChevronRight class="h-5 w-5" />
    </button>

    <div class="show-status">
      {{ index + 1 }} / {{ slides.length }} · 方向键翻页 · Esc 退出
    </div>
  </div>
</template>

<style scoped>
.slideshow {
  position: fixed;
  inset: 0;
  z-index: 200;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #111315;
}

.show-stage {
  overflow: hidden;
  box-shadow: 0 20px 60px rgb(0 0 0 / 55%);
  cursor: pointer;
}

.show-close {
  position: absolute;
  top: 16px;
  right: 16px;
  display: flex;
  height: 32px;
  width: 32px;
  align-items: center;
  justify-content: center;
  border-radius: 8px;
  background: rgb(255 255 255 / 8%);
  color: #d6d9de;
  cursor: pointer;
}

.show-close:hover {
  background: rgb(255 255 255 / 16%);
  color: #fff;
}

.show-nav {
  position: absolute;
  top: 50%;
  display: flex;
  height: 44px;
  width: 44px;
  transform: translateY(-50%);
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: rgb(255 255 255 / 8%);
  color: #d6d9de;
  cursor: pointer;
}

.show-nav:hover:not(:disabled) {
  background: rgb(255 255 255 / 18%);
  color: #fff;
}

.show-nav:disabled {
  opacity: 0.25;
  cursor: default;
}

.show-nav.left {
  left: 20px;
}

.show-nav.right {
  right: 20px;
}

.show-status {
  position: absolute;
  bottom: 18px;
  left: 50%;
  transform: translateX(-50%);
  font-size: 12px;
  color: #9aa0a8;
}
</style>
