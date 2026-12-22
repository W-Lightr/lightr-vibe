import { test } from 'node:test'
import assert from 'node:assert/strict'
import { restartVotes } from '../src/utils/restartVotes.ts'

const start = () => restartVotes('current', new Set(['main', 'office-window']))
const clean = { id: 'current', label: 'main', safe: true }
const office = { ...clean, label: 'office-window' }

test('every open window must confirm the current restart', async () => {
  const votes = start()
  votes.receive(clean)
  votes.receive(office)
  assert.equal(await votes.ready, true)
})

test('a dirty editor vetoes the restart even if another window is safe', async () => {
  const votes = start()
  votes.receive({ ...office, safe: false })
  votes.receive(clean)
  assert.equal(await votes.ready, false)
})

test('stale and duplicate confirmations cannot bypass a timeout', async () => {
  const votes = start()
  votes.receive(clean)
  votes.receive(clean)
  votes.receive({ ...office, id: 'previous' })
  votes.receive({ ...clean, label: 'unknown' })
  votes.cancel()
  votes.receive(office)
  assert.equal(await votes.ready, false)
})
