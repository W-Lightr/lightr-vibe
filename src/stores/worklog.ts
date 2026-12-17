import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { isWorklogDate, openWorklog } from '../services/worklogStorage.ts'
import type { Day } from '../types/worklog'

export const useWorklogStore = defineStore('worklog', () => {
  const { data, error: initialError, save } = openWorklog()
  const days = ref(data.days)
  const templates = ref(data.templates)
  const error = ref(initialError)

  // 合并同一轮修改，延期时只写入完整的移动结果。
  if (save) {
    watch([days, templates], () => {
      error.value = save({ days: days.value, templates: templates.value })
    }, { deep: true })
  }

  function ensureDay(date: string): Day {
    if (!isWorklogDate(date)) throw new RangeError('无效的日志日期')
    days.value[date] ??= { notes: '', blockers: '', plans: '', items: [] }
    return days.value[date]
  }

  function defer(date: string, id: string, target: string): void {
    if (!isWorklogDate(date) || !isWorklogDate(target) || target <= date) return
    const items = days.value[date]?.items
    if (!items) return
    const index = items.findIndex(item => item.id === id && item.status !== 'done')
    if (index < 0) return
    const destination = ensureDay(target)
    destination.items.push(...items.splice(index, 1))
  }

  return { days, templates, error, ensureDay, defer }
})
