<script setup lang="ts">
import { computed } from 'vue'
import { NDropdown } from 'naive-ui'
import { PanelsTopLeft } from 'lucide-vue-next'
import { useWorkbenchNavigation } from '../utils/workbenchWindow'
import { activities } from '../services/workbenchActivity'
import { isTauri } from '../utils/isTauri'

const { go } = useWorkbenchNavigation()
const options = computed(() => [
  { key: 'coding', label: '编码首页' },
  { key: 'office', label: isTauri() ? '文档创作 ↗' : '文档创作' },
  { key: 'tools', label: 'AI 工具箱' },
  { key: 'knowledge', label: '知识库' },
  ...(isTauri() ? [{ key: 'knowledge-window', label: '在新窗口打开知识库 ↗' }] : []),
  { key: 'tasks', label: '任务中心' },
  { key: 'todo', label: '工作日志' },
  { type: 'divider', key: 'divider' },
  { key: 'settings', label: '设置' },
])
</script>

<template>
  <NDropdown trigger="click" placement="bottom-start" :options="options" @select="key => go(key)">
    <button data-no-drag title="切换工作区" class="relative flex h-8 shrink-0 cursor-pointer items-center gap-1 self-center rounded-lg px-2 text-neutral-700 hover:bg-surface-hover">
      <PanelsTopLeft class="size-4" />
      <span v-if="activities.length" class="text-caption font-semibold text-emerald-700" :title="`${activities.length} 个任务，前往首页查看`">{{ activities.length }}</span>
    </button>
  </NDropdown>
</template>
