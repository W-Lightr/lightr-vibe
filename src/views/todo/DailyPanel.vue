<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { ChevronLeft, ChevronRight } from 'lucide-vue-next'
import { useWorklogStore } from '../../stores/worklog'
import TodoList from './TodoList.vue'
import { dateKey } from './report'

const props = defineProps<{ date: string }>()
const emit = defineEmits<{ 'update:date': [date: string] }>()
const store = useWorklogStore()
const today = ref(dateKey(new Date()))
let timer: number

function refreshToday() {
  const now = new Date()
  const previous = today.value
  today.value = dateKey(now)
  if (props.date === previous && previous !== today.value) emit('update:date', today.value)
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  window.clearTimeout(timer)
  timer = window.setTimeout(refreshToday, midnight.getTime() - now.getTime())
}

onMounted(() => {
  refreshToday()
  window.addEventListener('focus', refreshToday)
})
onUnmounted(() => {
  window.clearTimeout(timer)
  window.removeEventListener('focus', refreshToday)
})

const weekdays = ['一', '二', '三', '四', '五', '六', '日']
const selected = computed(() => new Date(props.date + 'T12:00:00'))
const cells = computed(() => {
  const year = selected.value.getFullYear()
  const month = selected.value.getMonth()
  const offset = (new Date(year, month, 1).getDay() + 6) % 7
  const count = new Date(year, month + 1, 0).getDate()
  return Array.from({ length: count }, (_, i) => {
    const key = dateKey(new Date(year, month, i + 1))
    const day = store.days[key]
    const items = day?.items ?? []
    const done = items.filter(item => item.status === 'done').length
    const doing = items.filter(item => item.status === 'doing').length
    const total = items.length
    const badge = total ? `${done}/${total}` : ''
    const hasNotes = day && [day.notes, day.blockers, day.plans].some(text => text.trim())
    return { key, number: i + 1, column: i === 0 ? offset + 1 : undefined, badge, hasNotes, done, doing, total }
  })
})

function shiftMonth(delta: number) {
  const current = selected.value
  const last = new Date(current.getFullYear(), current.getMonth() + delta + 1, 0)
  last.setDate(Math.min(current.getDate(), last.getDate()))
  emit('update:date', dateKey(last))
}

const statuses = [
  { key: 'done', label: '已完成', color: 'text-emerald-500' },
  { key: 'doing', label: '进行中', color: 'text-blue-500' },
  { key: 'todo', label: '待办', color: 'text-neutral-300' },
] as const

function stats(label: string, days: typeof cells.value) {
  const counts = { done: 0, doing: 0, todo: 0 }
  for (const day of days) {
    counts.done += day.done
    counts.doing += day.doing
    counts.todo += day.total - day.done - day.doing
  }
  const total = counts.done + counts.doing + counts.todo
  const done = total ? counts.done / total * 100 : 0
  const doing = total ? counts.doing / total * 100 : 0
  return { label, counts, total, done, doing }
}

const charts = computed(() => [
  stats('月度', cells.value),
  stats('单日', cells.value.filter(day => day.key === props.date)),
])
</script>

<template>
  <div class="@container text-body text-neutral-900">
    <div class="grid gap-4 @min-[640px]:min-h-[calc(100dvh-88px)] @min-[640px]:grid-cols-[300px_minmax(0,1fr)] @min-[640px]:grid-rows-[auto_1fr]">
      <aside class="rounded-card border border-line-subtle bg-surface-raised p-4 shadow-elev-1">
        <div class="mb-3 flex items-center gap-1">
          <h2 class="mr-auto text-title-sm font-semibold">
            {{ selected.getFullYear() }} 年 {{ selected.getMonth() + 1 }} 月
          </h2>
          <button class="control" aria-label="上个月" @click="shiftMonth(-1)"><ChevronLeft :size="16" /></button>
          <button class="control text-caption" @click="emit('update:date', today)">今天</button>
          <button class="control" aria-label="下个月" @click="shiftMonth(1)"><ChevronRight :size="16" /></button>
        </div>
        <div class="tnum grid grid-cols-7 gap-0.5 text-center">
          <span v-for="label in weekdays" :key="label" class="pb-2 text-caption text-neutral-500">{{ label }}</span>
          <button
            v-for="cell in cells" :key="cell.key"
            :style="{ gridColumnStart: cell.column }"
            class="flex h-11 cursor-pointer flex-col items-center justify-center rounded-lg transition-colors"
            :class="cell.key === date ? 'bg-neutral-900 text-neutral-50' : 'hover:bg-surface-hover'"
            :aria-pressed="cell.key === date"
            :aria-label="cell.key + (cell.badge ? ' 已完成 ' + cell.badge : cell.hasNotes ? ' 有记录' : '')"
            @click="emit('update:date', cell.key)"
          >
            <span :class="{ 'font-semibold underline underline-offset-2': cell.key === today }">{{ cell.number }}</span>
            <span class="flex h-4 items-center text-micro" :class="{ 'text-neutral-500': cell.key !== date }">
              <span v-if="cell.badge">{{ cell.badge }}</span>
              <span v-else-if="cell.hasNotes" class="size-1 rounded-full bg-current" />
            </span>
          </button>
        </div>
        <div class="mt-3 flex items-center gap-2 border-t border-line-subtle pt-3 text-caption text-neutral-500">
          <span class="size-1 rounded-full bg-current" />仅日志
          <span class="ml-auto">已完成 / 总待办</span>
        </div>
      </aside>

      <section aria-label="待办统计" class="flex flex-col rounded-card border border-line-subtle bg-surface-raised p-4 shadow-elev-1">
        <div class="flex items-center justify-between">
          <h2 class="text-title-sm font-semibold">待办统计</h2>
          <time class="tnum text-caption text-neutral-500" :datetime="date">{{ date }}</time>
        </div>
        <div class="my-4 grid flex-1 grid-cols-2 items-center gap-3">
          <figure v-for="chart in charts" :key="chart.label" :aria-label="chart.label + '完成率'" class="text-center">
            <div class="relative mx-auto grid aspect-square w-full max-w-28 place-items-center">
              <svg viewBox="0 0 100 100" aria-hidden="true" class="absolute inset-0 -rotate-90" fill="none" stroke-width="10">
                <circle cx="50" cy="50" r="44" stroke="currentColor" :class="chart.total ? 'text-neutral-300' : 'text-neutral-200'" />
                <circle v-if="chart.doing" cx="50" cy="50" r="44" pathLength="100" stroke="currentColor"
                  :class="statuses[1].color" :stroke-dasharray="chart.doing + ' 100'" :stroke-dashoffset="-chart.done" />
                <circle v-if="chart.done" cx="50" cy="50" r="44" pathLength="100" stroke="currentColor"
                  :class="statuses[0].color" :stroke-dasharray="chart.done + ' 100'" />
              </svg>
              <div v-if="chart.total" class="tnum">
                <strong class="text-title font-semibold">{{ Math.round(chart.done) }}%</strong>
                <div class="text-caption text-neutral-500">{{ chart.counts.done }} / {{ chart.total }}</div>
              </div>
              <span v-else class="text-caption text-neutral-500">暂无待办</span>
            </div>
            <figcaption class="mt-2 text-body-sm font-medium">{{ chart.label }}完成率</figcaption>
          </figure>
        </div>
        <table class="tnum w-full border-t border-line-subtle text-right text-caption text-neutral-600">
          <thead>
            <tr>
              <th class="pt-2 text-left font-medium">状态</th>
              <th v-for="chart in charts" :key="chart.label" class="pt-2 font-medium">{{ chart.label }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="status in statuses" :key="status.key">
              <th class="pt-1.5 text-left font-normal">
                <i class="mr-2 inline-block size-2 rounded-full bg-current" :class="status.color" />{{ status.label }}
              </th>
              <td v-for="chart in charts" :key="chart.label" class="pt-1.5">{{ chart.counts[status.key] }}</td>
            </tr>
          </tbody>
        </table>
      </section>

      <div class="grid min-w-0 auto-rows-fr gap-4 @min-[640px]:col-start-2 @min-[640px]:row-span-2 @min-[640px]:row-start-1">
        <TodoList :date="today" title="今日待办" />
        <TodoList v-if="date !== today" :date="date" title="所选日期待办" />
      </div>
    </div>
  </div>
</template>

<style scoped>
@reference "../../assets/main.css";
.control {
  @apply inline-flex h-7 min-w-7 cursor-pointer items-center justify-center rounded-md px-1.5 text-neutral-600 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40;
}
</style>
