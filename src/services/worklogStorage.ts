import type { Day } from '../types/worklog'

const key = 'lightr.worklog.v1'

export interface WorklogData {
  days: Record<string, Day>
  templates: { id: string; name: string; body: string }[]
}

export function isWorklogDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isDay(value: unknown): value is Day {
  return isRecord(value)
    && typeof value.notes === 'string'
    && typeof value.blockers === 'string'
    && typeof value.plans === 'string'
    && Array.isArray(value.items)
    && value.items.every((item: unknown) => isRecord(item)
      && typeof item.id === 'string'
      && typeof item.text === 'string'
      && (item.status === 'todo' || item.status === 'doing' || item.status === 'done'))
}

function isWorklog(value: unknown): value is WorklogData {
  return isRecord(value)
    && isRecord(value.days)
    && Object.entries(value.days).every(([date, day]) => isWorklogDate(date) && isDay(day))
    && Array.isArray(value.templates)
    && value.templates.every((template: unknown) => isRecord(template)
      && typeof template.id === 'string'
      && typeof template.name === 'string'
      && typeof template.body === 'string')
}

/** 读取失败时不提供写入路径，避免用空白日志覆盖原始数据。 */
export function openWorklog() {
  const empty: WorklogData = { days: {}, templates: [] }
  try {
    let previous = localStorage.getItem(key)
    const data: unknown = previous === null ? empty : JSON.parse(previous)
    if (!isWorklog(data)) {
      return { data: empty, error: '本地日志格式异常，原数据已保留，当前修改无法保存。' }
    }

    function save(current: WorklogData): string {
      try {
        if (localStorage.getItem(key) !== previous) {
          return '其他窗口已修改日志，请复制当前修改后重新加载。'
        }
        // 浏览日历时创建的空白日期无需持久化。
        const days = Object.fromEntries(Object.entries(current.days).filter(([, day]) =>
          day.items.length || day.notes || day.blockers || day.plans))
        if (!previous && !Object.keys(days).length && !current.templates.length) return ''
        const next = JSON.stringify({ days, templates: current.templates })
        if (next !== previous) localStorage.setItem(key, next)
        previous = next
        return ''
      } catch {
        return '本地保存失败，请检查存储空间。当前修改仅在本次打开期间保留。'
      }
    }

    return { data, error: '', save }
  } catch {
    return { data: empty, error: '无法读取本地日志，原数据已保留，当前修改无法保存。' }
  }
}
