import assert from 'node:assert/strict'
import test from 'node:test'
import { imagePermission, rememberImageApproval, forgetImageApproval } from '../src/utils/imagePermission.ts'

const input = { prompt: '雪后的森林', size: '1024x1024', n: 2 }
const event = {
  connId: 'chat', requestId: 'image:1',
  toolCall: { rawInput: input, title: '模型 · 2 张' },
}
const engine = { ...event, requestId: '1', toolCall: { rawInput: input, title: 'mcp__lightr-image__image_generate' } }

test('only auto can submit without consent, plan overrides a prior approval', () => {
  let submissions = 0
  for (const mode of ['plan', undefined, 'confirm', 'auto']) {
    if (imagePermission(event, mode) === 'allow') submissions++
  }
  assert.equal(submissions, 1)
  rememberImageApproval(engine)
  assert.equal(imagePermission(event, 'plan'), 'reject')
  assert.equal(imagePermission(event, 'confirm'), 'ask')
})

test('reuse only one exact engine approval for the same session and parameters', () => {
  rememberImageApproval(engine)
  assert.equal(imagePermission({ ...event, connId: 'other' }, 'confirm'), 'ask')
  assert.equal(imagePermission(event, 'confirm'), 'allow')
  assert.equal(imagePermission(event, 'confirm'), 'ask')
  rememberImageApproval(engine)
  assert.equal(imagePermission({ ...event, toolCall: { rawInput: { ...input, n: 4 } } }, 'confirm'), 'ask')
  rememberImageApproval(engine)
  forgetImageApproval(event.connId)
  assert.equal(imagePermission(event, 'confirm'), 'ask')
})
