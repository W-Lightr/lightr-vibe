<script setup lang="ts">
import { FileSearch, Terminal, X } from 'lucide-vue-next'
import type { MessageReference } from '../../../types/session'
import FileTypeIcon from '../../../components/FileTypeIcon.vue'

defineProps<{ references?: MessageReference[]; removable?: boolean }>()
defineEmits<{ remove: [index: number] }>()
const labels = { skill: '技能', command: '命令', file: '文件' }
</script>

<template>
  <div v-if="references?.length" class="flex min-w-0 flex-wrap gap-1.5">
    <span
      v-for="(item, index) in references" :key="item.kind + (item.kind === 'command' ? item.name : item.path)"
      class="inline-flex max-w-full items-center gap-1.5 rounded-md px-2 py-1 text-body-sm font-medium"
      :class="item.kind === 'file' ? 'border border-line bg-surface-panel text-neutral-800' : 'bg-blue-50 text-blue-600'"
      :title="item.kind === 'skill' ? item.source + ' · ' + item.path : item.kind === 'file' ? item.path : item.name"
    >
      <FileTypeIcon v-if="item.kind === 'file'" :name="item.name" type="file" size="inline" />
      <component v-else :is="item.kind === 'skill' ? FileSearch : Terminal" class="h-3.5 w-3.5 shrink-0" />
      <span class="truncate">{{ item.name }}</span>
      <button
        v-if="removable" type="button" :aria-label="'移除' + labels[item.kind] + ' ' + item.name"
        class="flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-blue-100"
        @click="$emit('remove', index)"
      >
        <X class="h-3 w-3" />
      </button>
    </span>
  </div>
</template>
