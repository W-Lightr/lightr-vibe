import test from 'node:test'
import assert from 'node:assert/strict'
import { rangeFor, summarize } from '../src/views/todo/report.ts'

test('local Monday to Sunday crosses year, leap month and single day', () => {
  for (const now of [new Date(2024, 11, 30, 0), new Date(2025, 0, 5, 23)]) {
    assert.deepEqual(rangeFor('本周', '', now), ['2024-12-30', '2025-01-05'])
  }
  assert.deepEqual(rangeFor('月报', '2024-02-15'), ['2024-02-01', '2024-02-29'])
  assert.deepEqual(rangeFor('日报', '2024-02-15'), ['2024-02-15', '2024-02-15'])
})

test('inclusive filter, chronological output, no recursive interpolation or hidden fields', () => {
  const day = { notes: '{{待办事项}}', blockers: 'hidden', plans: '', items: [{ text: 'finish', status: 'done' }] }
  const days = Object.fromEntries(['04','03','02','01'].map(d => ['2025-01-' + d, day]))
  assert.equal(summarize(days, '2025-01-02', '2025-01-03', '{{完成数量}} {{工作记录}}'),
    '2 - 2025-01-02 · {{待办事项}}\n- 2025-01-03 · {{待办事项}}')
  assert.equal(summarize(days, '2025-01-01', '2025-01-01', '{{已完成事项}}'), '- finish')
  assert.equal(summarize(days, '2025-01-05', '2025-01-06', 'empty'), '')
})

test('custom sections retain order, separate statuses and preserve multiline notes', () => {
  const date = '2026-12-17'
  const days = { [date]: {
    notes: '第一行\n第二行', blockers: '缺少反馈', plans: '跟进',
    items: [{ status: 'todo', text: '评审' }, { status: 'doing', text: '开发' }],
  } }
  const body = '{{后续计划}}\n{{待办事项}}\n{{进行中事项}}\n{{工作记录}}\n{{已完成事项}}'
  assert.equal(summarize(days, date, date, body), '- 跟进\n- 评审\n- 开发\n- 第一行\n  第二行\n暂无')
})
