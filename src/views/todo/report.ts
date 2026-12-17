import type { Day } from '../../types/worklog'

export function dateKey(date: Date): string {
  return [String(date.getFullYear()).padStart(4, '0'), String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')].join('-')
}

export type Period = '日报' | '本周' | '月报'

export function rangeFor(period: Period, selected: string, today = new Date()): [string, string] {
  if (period === '日报') return [selected, selected]
  const start = new Date(period === '本周' ? today : selected + 'T12:00:00')
  if (period === '本周') start.setDate(start.getDate() - (start.getDay() + 6) % 7)
  else start.setDate(1)
  const end = new Date(start)
  if (period === '本周') end.setDate(start.getDate() + 6)
  else end.setMonth(start.getMonth() + 1, 0)
  return [dateKey(start), dateKey(end)]
}

const sections = ['已完成事项', '进行中事项', '待办事项', '工作记录', '问题与解决方案', '后续计划'] as const
export const fields = ['开始日期', '结束日期', '完成数量', ...sections]
const statusLabel = { done: '已完成事项', doing: '进行中事项', todo: '待办事项' } as const

export const presets = ['日报', '周报', '月报'].map(name => ({
  id: name, name,
  body: '# 工作' + name + ' · {{开始日期}}' + (name === '日报' ? '' : ' 至 {{结束日期}}')
    + '\n\n共完成 {{完成数量}} 项工作'
    + sections.map(label => '\n\n## ' + label + '\n{{' + label + '}}').join(''),
}))

export function summarize(days: Record<string, Day>, start: string, end: string, body: string) {
  const lists = new Map<string, string[]>()
  let count = 0
  for (const date of Object.keys(days).filter(d => start <= d && d <= end).sort()) {
    const day = days[date]
    function add(label: typeof sections[number], text: string) {
      if (!text.trim()) return
      const entries = lists.get(label) ?? []
      entries.push('- ' + (start === end ? '' : date + ' · ') + text.trim().replace(/\n/g, '\n  '))
      lists.set(label, entries)
      if (label === '已完成事项') count++
    }
    for (const item of day.items) add(statusLabel[item.status], item.text)
    add('工作记录', day.notes)
    add('问题与解决方案', day.blockers)
    add('后续计划', day.plans)
  }
  if (!lists.size) return ''
  const values = new Map([['开始日期', start], ['结束日期', end], ['完成数量', String(count)]])
  for (const label of sections) values.set(label, lists.get(label)?.join('\n') ?? '暂无')
  return body.replace(/{{([^{}]+)}}/g, (token, key: string) => values.get(key) ?? token)
}
