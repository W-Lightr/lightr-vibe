<script setup lang="ts">
// 左侧模式栏：文档 / 表格 / 演示。当前只切换工作区视图，不负责文档状态。
import { FileText, Presentation, Table2 } from 'lucide-vue-next'
import type { Component } from 'vue'
import { OFFICE_MODES, type OfficeMode } from '../../../types/office'

const mode = defineModel<OfficeMode>({ required: true })

const icons: Record<OfficeMode, Component> = {
  doc: FileText,
  sheet: Table2,
  slide: Presentation,
}
</script>

<template>
  <aside class="flex w-56 shrink-0 flex-col border-r border-line-subtle bg-surface-panel">
    <div class="px-4 pt-4 pb-3">
      <p class="text-title-sm font-semibold text-neutral-900">文档创作</p>
      <p class="mt-1 text-caption text-neutral-500">AI Office 工作区</p>
    </div>

    <nav class="flex flex-col gap-1 px-2">
      <button
        v-for="item in OFFICE_MODES"
        :key="item.value"
        class="group flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors"
        :class="
          mode === item.value
            ? 'bg-surface-active font-medium text-neutral-900'
            : 'text-neutral-600 hover:bg-surface-hover hover:text-neutral-900'
        "
        @click="mode = item.value"
      >
        <component
          :is="icons[item.value]"
          class="h-4 w-4 shrink-0"
          :class="mode === item.value ? 'text-neutral-900' : 'text-neutral-500'"
        />
        <span class="min-w-0 flex-1">
          <span class="block text-body">{{ item.label }}</span>
          <span class="block text-caption text-neutral-500">{{ item.description }}</span>
        </span>
      </button>
    </nav>

    <div class="mt-auto p-3">
      <div class="rounded-card border border-line-subtle bg-surface-raised p-3 shadow-elev-1">
        <p class="text-caption font-medium text-neutral-700">Lightr Agent</p>
        <p class="mt-1 text-caption text-neutral-500">
          桌面端可读取并修改文档、表格与演示；浏览器预览不启动 Agent。
        </p>
      </div>
    </div>
  </aside>
</template>
