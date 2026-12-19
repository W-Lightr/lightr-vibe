import assert from 'node:assert/strict'
import test from 'node:test'
import { createRenderer, ref } from 'vue'
import { useVoiceInput } from '../src/composables/useVoiceInput.ts'

test('online dictation stops on inactivity and ignores cancelled results', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let session
  class Recognition {
    start() { session = this; this.onstart() }
    stop() { this.stopped = true }
    abort() { this.onend() }
    result(text, isFinal) {
      this.onresult({ results: [{ isFinal, 0: { transcript: text } }] })
    }
  }
  globalThis.window = { webkitSpeechRecognition: Recognition }
  const id = ref('one')
  const drafts = []
  let voice
  const app = createRenderer({
    createComment: () => ({}), insert() {}, remove() {},
  }).createApp({
    setup() {
      voice = useVoiceInput(() => id.value, text => drafts.push(text), assert.fail)
      return () => null
    },
  })
  app.mount({})
  t.after(() => { app.unmount(); delete globalThis.window })
  voice.start()
  t.mock.timers.tick(2000)
  assert.equal(session.stopped, true)
  session.onend()
  assert.deepEqual(drafts, [])

  voice.start()
  t.mock.timers.tick(1500)
  session.onspeechstart()
  t.mock.timers.tick(1500)
  session.result('中间', false)
  t.mock.timers.tick(1999)
  assert.equal(voice.state.value, 'recording')
  t.mock.timers.tick(1)
  assert.equal(voice.state.value, 'processing')
  assert.deepEqual(drafts, [])
  session.result('最终文字', true)
  session.onend()
  assert.deepEqual(drafts, ['最终文字'])

  voice.start()
  session.result('保留', true)
  session.onspeechend()
  t.mock.timers.tick(2000)
  session.onerror({ error: 'no-speech' })
  voice.start()
  const old = session
  id.value = 'two'
  voice.start()
  old.result('丢弃', true)
  old.onend()
  assert.equal(voice.state.value, 'recording')
  voice.cancel()
  t.mock.timers.tick(60000)
  assert.deepEqual(drafts, ['最终文字', '保留'])
})
