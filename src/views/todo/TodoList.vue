<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NPopconfirm, useMessage } from 'naive-ui'
import { CalendarClock, ListChecks, Pencil, Plus, Trash2 } from 'lucide-vue-next'
import { useWorklogStore } from '../../stores/worklog'
import type { Todo } from '../../types/worklog'
import { createId } from '../../utils/id'
import { dateKey } from './report'
import AppSelect from '../../components/AppSelect.vue'

const statusOptions = [
  { label: '待办', value: 'todo' },
  { label: '进行中', value: 'doing' },
  { label: '已完成', value: 'done' },
]

const props = defineProps<{ date: string; title: string }>()
const store = useWorklogStore()
const message = useMessage()
const drafts = ref<Record<string, string>>({})
const editor = ref<{ id: string; mode: 'edit' | 'defer'; value: string } | null>(null)
const selected = computed(() => new Date(props.date + 'T12:00:00'))
const tomorrow = computed(() => {
  const next = new Date(selected.value)
  next.setDate(next.getDate() + 1)
  return dateKey(next)
})
const items = computed(() => store.days[props.date]?.items ?? [])
const completed = computed(() => items.value.filter(item => item.status === 'done').length)

watch(() => props.date, () => { editor.value = null })

function addTodo() {
  const text = drafts.value[props.date]?.trim()
  if (!text) return
  store.ensureDay(props.date).items.push({ id: createId('todo'), text, status: 'todo' })
  drafts.value[props.date] = ''
}

function save(item: Todo) {
  const edit = editor.value
  if (!edit || !edit.value.trim()) return
  if (edit.mode === 'edit') {
    item.text = edit.value.trim()
  } else {
    if (edit.value <= props.date) return
    store.defer(props.date, item.id, edit.value)
    message.success(`已延期至 ${edit.value}`)
  }
  editor.value = null
}
</script>

<template>
  <section :aria-label="title" class="flex min-w-0 flex-col rounded-card border border-line-subtle bg-surface-raised p-4 shadow-elev-1">
    <div class="mb-3 flex flex-wrap items-center gap-2">
      <ListChecks :size="17" class="text-neutral-500" />
      <h2 class="text-title-sm font-semibold">{{ title }}</h2>
      <time :datetime="date" class="tnum text-caption text-neutral-500">{{ selected.getMonth() + 1 }} 月 {{ selected.getDate() }} 日</time>
      <span class="tnum ml-auto text-caption text-neutral-500">已完成 {{ completed }} / {{ items.length }}</span>
    </div>
    <form class="flex gap-2" @submit.prevent="addTodo">
      <input v-model="drafts[date]" aria-label="新待办" class="field-focus min-w-0 flex-1 rounded-lg border border-line px-3" placeholder="输入待办，按回车添加" />
      <button class="flex h-9 cursor-pointer items-center gap-1 rounded-lg bg-neutral-900 px-3 text-neutral-50 disabled:opacity-40" :disabled="!drafts[date]?.trim()">
        <Plus :size="16" />添加
      </button>
    </form>
    <p v-if="!items.length" class="flex min-h-24 flex-1 items-center justify-center text-body-sm text-neutral-500">
      暂无待办，在上方添加第一项任务
    </p>
    <ul v-else class="mt-2 min-h-36 flex-1 divide-y divide-line-subtle overflow-y-auto @min-[640px]:h-0">
      <li v-for="(item, index) in items" :key="item.id" class="mt-1 pt-1">
        <form v-if="editor && editor.id === item.id" class="flex flex-wrap items-center gap-2 py-1" @submit.prevent="save(item)" @keydown.esc="editor = null">
          <span v-if="editor.mode === 'defer'">延期至</span>
          <input
            v-model="editor.value" class="field-focus h-8 min-w-0 flex-1 rounded-lg border border-line px-2"
            :type="editor.mode === 'defer' ? 'date' : 'text'" :aria-label="editor.mode === 'defer' ? '延期至' : '编辑待办'"
            :min="editor.mode === 'defer' ? tomorrow : undefined"
            :max="editor.mode === 'defer' ? '9999-12-31' : undefined"
            required
          />
          <button class="control" :disabled="!editor.value.trim() || (editor.mode === 'defer' && editor.value <= date)">确认</button>
          <button type="button" class="control" @click="editor = null">取消</button>
        </form>
        <div v-else class="flex min-h-9 items-center gap-1">
          <input
            type="checkbox" class="mr-1 size-4 shrink-0 cursor-pointer accent-neutral-900"
            :checked="item.status === 'done'" :aria-label="item.text"
            @change="item.status = item.status === 'done' ? 'todo' : 'done'"
          />
          <span class="min-w-0 flex-1 wrap-anywhere" :class="{ 'text-neutral-500 line-through': item.status === 'done' }">{{ item.text }}</span>
          <div class="w-20 shrink-0">
            <AppSelect
              size="sm"
              block
              :model-value="item.status"
              :options="statusOptions"
              aria-label="待办状态"
              @update:model-value="(value: string | number) => (item.status = value as Todo['status'])"
            />
          </div>
          <button v-if="item.status !== 'done'" class="control" aria-label="延期" title="延期" @click="editor = { id: item.id, mode: 'defer', value: tomorrow }"><CalendarClock :size="15" /></button>
          <button class="control" aria-label="编辑" title="编辑" @click="editor = { id: item.id, mode: 'edit', value: item.text }"><Pencil :size="14" /></button>
          <NPopconfirm positive-text="删除" negative-text="取消" @positive-click="items.splice(index, 1)">
            <template #trigger><button class="control hover:text-red-600" aria-label="删除" title="删除"><Trash2 :size="15" /></button></template>
            确定删除这条待办吗？
          </NPopconfirm>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
@reference "../../assets/main.css";
.control {
  @apply inline-flex h-7 min-w-7 cursor-pointer items-center justify-center rounded-md px-1.5 text-neutral-600 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40;
}
</style>
