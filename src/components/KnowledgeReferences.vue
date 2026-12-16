<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  listOfficeReferences,
  MAX_OFFICE_REFERENCES,
  OFFICE_EXCERPT_LENGTH,
  type OfficeReference,
} from '../services/officeReferences'

defineProps<{ disabled: boolean; agentName: string; coding?: boolean }>()
const selected = defineModel<OfficeReference[]>({ required: true })
const open = ref(false)
const loading = ref(false)
const error = ref('')
const search = ref('')
const files = ref<OfficeReference[]>([])
const matches = computed(() => files.value.filter((file) =>
  file.label.toLowerCase().includes(search.value.trim().toLowerCase()),
))

async function refresh(): Promise<void> {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    files.value = await listOfficeReferences()
  } catch (cause) {
    error.value = `知识库读取失败：${String(cause)}`
  } finally {
    loading.value = false
  }
}

function chosen(file: OfficeReference): boolean {
  return selected.value.some(({ key }) => key === file.key)
}

function toggle(file: OfficeReference): void {
  if (chosen(file)) selected.value = selected.value.filter(({ key }) => key !== file.key)
  else if (file.available && selected.value.length < MAX_OFFICE_REFERENCES) {
    selected.value = [...selected.value, file]
  }
}
</script>

<template>
  <div class="mb-1.5 text-caption text-neutral-600">
    <button
      class="cursor-pointer rounded-md px-2 py-1 hover:bg-neutral-100 disabled:opacity-50"
      :disabled="disabled"
      :aria-expanded="open"
      @click="open = !open; if (open) refresh()"
    >{{ open ? '收起知识库' : '＋ 引用知识库' }} · {{ selected.length }}/{{ MAX_OFFICE_REFERENCES }}</button>
    <div v-if="open && !disabled" class="rounded-lg border border-neutral-200 p-2">
      <input v-model="search" aria-label="搜索知识库文件" placeholder="搜索知识库或文件名" class="mb-1 w-full rounded bg-neutral-100 px-2 py-1" />
      <div class="max-h-32 overflow-auto">
        <p v-if="loading">正在读取知识库…</p>
        <p v-else-if="error" role="alert" class="break-all text-red-600">{{ error }} <button class="underline" @click="refresh">重试</button></p>
        <p v-else-if="!matches.length">{{ files.length ? '没有匹配的文件' : '知识库暂无文件，请先导入并完成解析。' }}</p>
        <template v-else>
          <label v-for="file in matches" :key="file.key" class="flex items-center gap-1.5 py-1">
            <input type="checkbox" :checked="chosen(file)" :disabled="!chosen(file) && (!file.available || selected.length >= MAX_OFFICE_REFERENCES)" @change="toggle(file)" />
            <span class="truncate" :title="file.label">{{ file.label }}</span>
            <span v-if="!file.available" class="shrink-0 text-neutral-500">需重新解析</span>
          </label>
        </template>
      </div>
    </div>
    <button v-for="file in selected" :key="file.key" class="mt-1 flex w-full items-center justify-between rounded bg-neutral-100 px-2 py-1" :title="`移除 ${file.label}`" :disabled="disabled" @click="toggle(file)">
      <span class="truncate">{{ file.label }}</span> ×
    </button>
    <p v-if="selected.length" class="mt-1 px-1 text-micro">发送给 {{ agentName }}，每篇取知识页前 {{ OFFICE_EXCERPT_LENGTH }} 字，{{ coding ? '摘录将保存在编码会话中' : '本次使用独立会话' }}。</p>
  </div>
</template>
