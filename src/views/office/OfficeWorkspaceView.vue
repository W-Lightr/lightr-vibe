<script setup lang="ts">
// 独立文档创作窗口：顶部窗口栏 + 左侧模式栏 + 主工作区 + Lightr Agent 面板。
// 同一 SFC 服务 /office-window（桌面独立窗口）与 /office（浏览器回退）。
import { defineAsyncComponent, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ArrowLeft, FileText } from 'lucide-vue-next'
import WindowControls from '../coding/components/WindowControls.vue'
import OfficeSidebar from './components/OfficeSidebar.vue'
import WordEditor from './components/WordEditor.vue'
import OfficeAiPanel from './components/OfficeAiPanel.vue'
import OfficeComingSoon from './components/OfficeComingSoon.vue'

// Univer / Konva 体积大，只有切到对应模式时才加载。
const SheetEditor = defineAsyncComponent(() => import('./components/SheetEditor.vue'))
const SlideEditor = defineAsyncComponent(() => import('./components/SlideEditor.vue'))
import { getAppWindow } from '../../utils/window'
import type { OfficeMode } from '../../types/office'

const router = useRouter()
const appWindow = getAppWindow()
const mode = ref<OfficeMode>('doc')

function goHome(): void {
  void router.push('/')
}
</script>

<template>
  <div class="flex h-full flex-col bg-surface-app">
    <header
      data-drag-region
      class="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface-raised pr-2 pl-3"
    >
      <button
        v-if="!appWindow"
        class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-surface-hover hover:text-neutral-700"
        title="返回首页"
        data-no-drag
        @click="goHome"
      >
        <ArrowLeft class="h-4 w-4" />
      </button>
      <FileText class="h-4 w-4 shrink-0 text-neutral-500" />
      <h1 class="shrink-0 text-title font-semibold text-neutral-900">文档创作</h1>
      <span class="text-caption text-neutral-500">AI Office</span>
      <span class="flex-1" />
      <WindowControls />
    </header>

    <div class="flex min-h-0 flex-1">
      <OfficeSidebar v-model="mode" />
      <main class="flex min-h-0 min-w-0 flex-1 flex-col">
        <WordEditor v-if="mode === 'doc'" />
        <SheetEditor v-else-if="mode === 'sheet'" />
        <SlideEditor v-else-if="mode === 'slide'" />
        <OfficeComingSoon v-else :mode="mode" />
      </main>
      <OfficeAiPanel v-if="mode === 'doc'" mode="doc" />
      <OfficeAiPanel v-else-if="mode === 'slide'" mode="slide" />
      <OfficeAiPanel v-else mode="sheet" />
    </div>
  </div>
</template>
