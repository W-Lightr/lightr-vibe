<script setup lang="ts">
// 设置左菜单：只保留已实现的分区；「调试」仅在开发者模式解锁后出现。
import {
  BookOpen,
  Bot,
  Bug,
  Globe,
  Image,
  Info,
  Palette,
  PanelsTopLeft,
  Plug,
  Sparkles,
} from 'lucide-vue-next'
import { computed } from 'vue'
import type { Component } from 'vue'
import type { SettingsSectionId } from '../../../types/settings'

interface MenuEntry {
  id: SettingsSectionId
  label: string
  icon: Component
}

const props = defineProps<{ activeSection: SettingsSectionId; developerMode?: boolean }>()
const emit = defineEmits<{ 'update:activeSection': [value: SettingsSectionId] }>()

const entries = computed<MenuEntry[]>(() => {
  const list: MenuEntry[] = [
    { id: 'workspace', label: '工作区偏好', icon: PanelsTopLeft },
    { id: 'appearance', label: '外观', icon: Palette },
    { id: 'agent', label: 'Agent 管理', icon: Bot },
    { id: 'image', label: '生图渠道', icon: Image },
    { id: 'mcp', label: 'MCP', icon: Plug },
    { id: 'skills', label: 'Skills', icon: Sparkles },
    { id: 'browser', label: '浏览器操作', icon: Globe },
    { id: 'knowledge', label: '知识库', icon: BookOpen },
    { id: 'about', label: '关于', icon: Info },
  ]
  if (props.developerMode) list.push({ id: 'debug', label: '调试', icon: Bug })
  return list
})

function onSelect(entry: MenuEntry) {
  emit('update:activeSection', entry.id)
}
</script>

<template>
  <!-- 左菜单：白底细边框分隔，选中态 bg-surface-active（ui-style.md） -->
  <nav class="flex w-[184px] shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-line bg-surface-raised p-2">
    <button
      v-for="entry in entries"
      :key="entry.id"
      class="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-body transition-colors"
      :class="
        props.activeSection === entry.id
          ? 'bg-surface-active font-medium text-neutral-900'
          : 'text-neutral-700 hover:bg-surface-hover'
      "
      :title="entry.label"
      @click="onSelect(entry)"
    >
      <component :is="entry.icon" class="h-4 w-4 shrink-0 text-neutral-500" />
      <span class="min-w-0 flex-1 truncate">{{ entry.label }}</span>
      <span
        v-if="entry.id === 'debug'"
        class="shrink-0 rounded-full bg-amber-50 px-1 text-[10px] text-amber-700"
      >
        隐藏
      </span>
    </button>
  </nav>
</template>
