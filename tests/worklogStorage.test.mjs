import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia } from 'pinia'
import { nextTick } from 'vue'
import { useWorklogStore } from '../src/stores/worklog.ts'

function fixture(t, raw = null) {
  const storage = {
    raw,
    getItem() { return this.raw },
    setItem(_, value) { this.raw = value },
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  })
  return storage
}

const open = () => useWorklogStore(createPinia())

test('reload keeps nested edits, templates and a single deferred item', async t => {
  const storage = fixture(t)
  const store = open()
  const day = store.ensureDay('2024-02-29')
  await nextTick()
  assert.equal(storage.raw, null)
  day.notes = '补录'
  day.items.push({ id: 'a', text: '文档', status: 'todo' }, { id: 'b', text: '测试', status: 'done' })
  store.templates.push({ id: 'c', name: '简报', body: '{{日志}}' })
  await nextTick()
  day.items[0].status = 'doing'
  for (const id of ['a', 'b', 'a']) store.defer('2024-02-29', id, '2024-03-01')
  await nextTick()
  const restored = open()
  assert.equal(restored.days['2024-02-29'].notes, '补录')
  assert.deepEqual(restored.days['2024-02-29'].items.map(item => item.id), ['b'])
  assert.deepEqual(restored.days['2024-03-01'].items, [{ id: 'a', text: '文档', status: 'doing' }])
  assert.deepEqual(restored.templates, store.templates)
})

test('corrupt and incompatible data stay untouched', async t => {
  const storage = fixture(t)
  for (const raw of ['{', '{"days":{"2023-02-29":{}},"templates":[]}', '{"days":{},"templates":[null]}']) {
    storage.raw = raw
    const store = open()
    assert.ok(store.error)
    store.ensureDay('2024-01-01').plans = '计划'
    await nextTick()
    assert.equal(storage.raw, raw)
  }
})

test('write failures preserve edits and a later edit retries safely', async t => {
  const storage = fixture(t)
  const store = open()
  const save = storage.setItem
  storage.setItem = () => { throw new Error('quota') }
  const day = store.ensureDay('2024-01-01')
  day.notes = '保留'
  await nextTick()
  assert.ok(store.error)
  storage.setItem = save
  day.plans = '重试'
  await nextTick()
  assert.equal(store.error, '')
  assert.equal(open().days['2024-01-01'].notes, '保留')
  storage.raw = 'changed externally'
  day.notes = '冲突'
  await nextTick()
  assert.ok(store.error)
  assert.equal(storage.raw, 'changed externally')
})
