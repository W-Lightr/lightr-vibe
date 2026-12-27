// Run with a local Vite server. All IPC is mocked and the browser blocks non-local requests.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const page = await browser.newPage()
  const origin = 'http://localhost:' + (process.argv[2] || '1420')
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/test') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
    return route.continue()
  })
  await page.goto(origin + '/test')
  const results = await page.evaluate(async () => {
    const calls = []
    const src = document.createElement('canvas').toDataURL()
    const jobs = [{ id: 'private', prompt: '森林里的狐狸', images: [{ id: 'fox' }] }]
    const channel = { id: 'demo', model: 'test', models: ['test'], isDefault: true,
      enabled: true, baseUrl: 'https://example.invalid', hasKey: false }
    let agentToolsEnabled = false
    window.__TAURI_INTERNALS__ = {
      async invoke(cmd, args) {
        calls.push(cmd)
        if (cmd === 'image_settings_get') return { agentToolsEnabled }
        if (cmd === 'image_channels') return [channel]
        if (cmd === 'image_history') return structuredClone(jobs)
        if (cmd === 'image_read') return src
        if (cmd === 'image_generate') {
          const failed = args.input.id.includes('failed')
          const job = { ...args.input, images: failed ? [] : [{ id: 'created' }],
            status: failed ? 'failed' : 'succeeded' }
          jobs.push(job)
          return job
        }
        if (cmd === 'image_search') return [1, 2].map(i => ({
          url: 'https://example.invalid/' + i, source: 'Openverse', author: 'Alice', license: 'CC BY',
        }))
        if (cmd === 'image_fetch') return { dataUrl: src }
        throw new Error(cmd)
      },
    }
    const { mediaAvailability, resolveMedia } = await import('/src/views/office/components/slideMedia.ts')
    const options = { gallery: false, web: false, generate: false, svg: true, density: 'medium' }
    const controller = new AbortController()
    const result = {}
    const get = (key, used = new Set()) => resolveMedia('狐狸', options, key, used, controller.signal)
    result.none = await get('empty')
    result.noCalls = calls.length === 0
    options.gallery = true
    result.local = (await get('local')).id
    result.private = calls.every(c => c === 'image_history' || c === 'image_read')
    options.generate = true
    result.disabled = (await get('disabled')).id
    agentToolsEnabled = true
    result.missingKey = (await mediaAvailability()).generate
    channel.hasKey = true
    result.available = await mediaAvailability()
    options.web = true
    result.created = (await get('same')).id
    result.recovered = (await get('same')).id
    result.fallback = (await get('failed')).id
    result.failedRetry = (await get('failed')).id
    result.payments = calls.filter(c => c === 'image_generate').length
    result.noSearch = !calls.includes('image_search')
    options.gallery = options.generate = false
    const seen = new Set()
    const first = await get('first', seen)
    result.credit = first.credit
    result.unique = first.id !== (await get('second', seen)).id && seen.size === 2
    result.empty = await get('third', seen)
    const before = calls.length
    controller.abort()
    result.aborted = await get('aborted').catch(e => e.name === 'AbortError' && calls.length === before)
    const cancel = new AbortController()
    const previous = window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === 'image_search') return new Promise(() => {})
      return previous(cmd, args)
    }
    const pending = resolveMedia('森林', options, 'paused', seen, cancel.signal)
    cancel.abort()
    result.paused = await Promise.race([
      pending.catch(e => e.name === 'AbortError'),
      new Promise(resolve => setTimeout(() => resolve(false), 1000)),
    ])
    return result
  })
  assert.deepEqual(results, {
    none: null, noCalls: true, local: 'art:fox', private: true,
    disabled: 'art:fox', missingKey: false, available: { gallery: true, generate: true },
    created: 'art:created', recovered: 'art:created', fallback: 'art:fox', failedRetry: 'art:fox',
    payments: 2, noSearch: true, credit: 'Alice / Openverse · CC BY', unique: true, empty: null, aborted: true, paused: true,
  })

  const failuresGuard = await page.evaluate(async () => {
    const { formatMediaFailure, resolveMedia } = await import('/src/views/office/components/slideMedia.ts')
    const src = document.createElement('canvas').toDataURL()
    const inputs = []
    const studioJobs = [{ id: 'gallery-job', prompt: '狐狸', status: 'succeeded', model: 'gallery-model', images: [{ id: 'gallery-fox' }] }]
    const state = { mode: 'fail-once', pendingFail: true, generateCalls: 0, readCalls: 0 }
    const channel = {
      id: 'demo', name: '示例渠道', model: 'gpt-image-2.5-flare', models: ['gpt-image-2.5-flare'],
      isDefault: true, enabled: true, baseUrl: 'https://example.invalid/v1', hasKey: true,
      capabilities: ['size', 'n'],
    }
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === 'image_settings_get') return { agentToolsEnabled: true }
      if (cmd === 'image_channels') return [structuredClone(channel)]
      if (cmd === 'image_history') return structuredClone(studioJobs)
      if (cmd === 'image_read') {
        state.readCalls += 1
        if (state.mode === 'read-fail') throw new Error('无法读取作品文件')
        return src
      }
      if (cmd === 'image_generate') {
        state.generateCalls += 1
        inputs.push(structuredClone(args.input))
        const failed = state.mode === 'always-fail' || (state.mode === 'fail-once' && state.pendingFail)
        if (state.mode === 'fail-once') state.pendingFail = false
        if (state.mode === 'throw') throw new Error('连接中断 https://secret.example/v1?key=sk-secret123456')
        const job = {
          ...args.input, model: args.input.model, prompt: args.input.prompt, channelName: channel.name,
          createdAt: Date.now(), source: 'studio',
          status: failed ? 'failed' : 'succeeded',
          ...(failed ? { error: '图片服务请求失败（HTTP 500）', images: [] } : {
            images: [{ id: 'gen-art-' + args.input.id, path: 'art.png', favorite: false }],
          }),
        }
        studioJobs.unshift(job)
        return structuredClone(job)
      }
      throw new Error('unexpected ipc ' + cmd)
    }
    const options = { svg: false, gallery: false, web: false, generate: true, density: 'medium' }
    const signal = new AbortController().signal
    const out = {}

    // 1) HTTP 500 failed job: keep model/status/reason/advice and do not auto-resubmit on same task key.
    const failures1 = []
    out.firstFailed = await resolveMedia('狐狸', options, 'fail500', new Set(), signal, '', failures1)
    out.firstFailure = failures1[0]
    out.firstFailureText = failures1[0] ? formatMediaFailure(failures1[0]) : ''
    out.callsAfterFirst = state.generateCalls
    const failures2 = []
    out.sameKeyReuse = await resolveMedia('狐狸', options, 'fail500', new Set(), signal, '', failures2)
    out.callsAfterReuse = state.generateCalls
    out.sameKeyFailure = failures2[0]

    // 2) Explicit new task key succeeds and inserts; both requests carry the Studio-compatible landscape size.
    state.mode = 'succeed'
    const failures3 = []
    const retried = await resolveMedia('狐狸', options, 'fail500-retry', new Set(), signal, '', failures3)
    out.retried = retried?.id
    out.retryCredits = retried?.credit
    out.callsAfterRetry = state.generateCalls

    // 3) Thrown / ambiguous transport error is sanitized and never automatically resubmitted.
    state.mode = 'throw'
    const failures4 = []
    out.unclear = await resolveMedia('狐狸', options, 'unclear', new Set(), signal, '', failures4)
    out.unclearFailure = failures4[0]
    out.unclearText = failures4[0] ? formatMediaFailure(failures4[0]) : ''
    out.unclearCount = state.generateCalls
    const failures5 = []
    await resolveMedia('狐狸', options, 'unclear', new Set(), signal, '', failures5)
    out.unclearReuseCount = state.generateCalls
    out.unclearAgain = failures5[0]

    // 4) Existing running job without images: keep reuse protection, no new paid call.
    const beforeRunning = state.generateCalls
    studioJobs.unshift({
      id: 'ppt-running', channelId: channel.id, model: channel.model, prompt: '狐狸',
      status: 'running', images: [],
    })
    const failures6 = []
    out.running = await resolveMedia('狐狸', options, 'running', new Set(), signal, '', failures6)
    out.runningFailure = failures6[0]
    out.runningNoCall = state.generateCalls === beforeRunning

    // 5) Existing image but image_read failure: keep generated result, no re-generation.
    const beforeRead = state.generateCalls
    studioJobs.unshift({
      id: 'ppt-read-fail', channelId: channel.id, model: channel.model, prompt: '狐狸',
      status: 'succeeded', images: [{ id: 'existing-art', path: 'x.png', favorite: false }],
    })
    state.mode = 'read-fail'
    const failures7 = []
    out.readFailed = await resolveMedia('狐狸', options, 'read-fail', new Set(), signal, '', failures7)
    out.readFailure = failures7[0]
    out.readNoCall = state.generateCalls === beforeRead

    // 6) Gallery fallback after generate failure preserves the failure reason for deck/single-image display.
    state.mode = 'always-fail'
    const galleryOptions = { ...options, gallery: true }
    const failures8 = []
    const fallbackUsed = new Set(['art:existing-art', 'art:gen-art-ppt-fail500-retry'])
    const fallback = await resolveMedia('狐狸', galleryOptions, 'fallback', fallbackUsed, signal, '', failures8)
    out.fallbackId = fallback?.id
    out.fallbackFailure = failures8.find(f => f.source === 'generate')

    // 7) Channel without size capability: omit size entirely.
    channel.capabilities = []
    state.mode = 'succeed'
    const failures9 = []
    out.noSize = await resolveMedia('狐狸', options, 'no-size', new Set(), signal, '', failures9)
    out.noSizeInput = inputs.at(-1)
    out.inputs = structuredClone(inputs)
    out.finalGenerateCalls = state.generateCalls
    return out
  })

  assert.equal(failuresGuard.firstFailed, null)
  assert.equal(failuresGuard.firstFailure.source, 'generate')
  assert.equal(failuresGuard.firstFailure.model, 'gpt-image-2.5-flare')
  assert.equal(failuresGuard.firstFailure.httpStatus, 500)
  assert.equal(failuresGuard.firstFailure.retryable, true)
  assert.match(failuresGuard.firstFailureText, /gpt-image-2\.5-flare/)
  assert.match(failuresGuard.firstFailureText, /HTTP 500/)
  assert.match(failuresGuard.firstFailureText, /建议：/)
  assert.equal(failuresGuard.callsAfterFirst, 1)
  assert.equal(failuresGuard.sameKeyReuse, null)
  assert.equal(failuresGuard.callsAfterReuse, 1, 'same key must not auto-resubmit a failed job')
  assert.equal(failuresGuard.sameKeyFailure.retryable, true)
  assert.equal(failuresGuard.retried, 'art:gen-art-ppt-fail500-retry')
  assert.match(failuresGuard.retryCredits, /gpt-image-2\.5-flare/)
  assert.equal(failuresGuard.callsAfterRetry, 2)
  assert.equal(failuresGuard.inputs.length, 5)
  assert.equal(failuresGuard.inputs[0].id, 'ppt-fail500')
  assert.equal(failuresGuard.inputs[1].id, 'ppt-fail500-retry')
  assert.equal(failuresGuard.inputs[2].id, 'ppt-unclear')
  assert.equal(failuresGuard.inputs[3].id, 'ppt-fallback')
  assert.equal(failuresGuard.inputs[4].id, 'ppt-no-size')
  assert.notEqual(failuresGuard.inputs[0].id, failuresGuard.inputs[1].id)
  assert.equal(failuresGuard.inputs[0].model, 'gpt-image-2.5-flare')
  assert.equal(failuresGuard.inputs[0].size, '1024x576')
  assert.equal(failuresGuard.inputs[1].size, '1024x576')
  assert.equal(failuresGuard.unclear, null)
  assert.equal(failuresGuard.unclearFailure.retryable, false)
  assert.doesNotMatch(failuresGuard.unclearFailure.reason, /secret|https?:\/\//i)
  assert.doesNotMatch(failuresGuard.unclearText, /secret|https?:\/\//i)
  assert.equal(failuresGuard.unclearCount, 3)
  assert.equal(failuresGuard.unclearReuseCount, 3, 'ambiguous submission must not auto-retry')
  assert.equal(failuresGuard.unclearAgain.retryable, false)
  assert.equal(failuresGuard.running, null)
  assert.equal(failuresGuard.runningFailure.retryable, false)
  assert.equal(failuresGuard.runningNoCall, true)
  assert.match(failuresGuard.runningFailure.advice, /未重复提交|不会自动重复提交/)
  assert.equal(failuresGuard.readFailed, null)
  assert.equal(failuresGuard.readFailure.retryable, false)
  assert.equal(failuresGuard.readNoCall, true)
  assert.match(failuresGuard.readFailure.advice, /不会自动重新生图/)
  assert.equal(failuresGuard.fallbackId, 'art:gallery-fox')
  assert.equal(failuresGuard.fallbackFailure.httpStatus, 500)
  assert.equal(failuresGuard.fallbackFailure.model, 'gpt-image-2.5-flare')
  assert.equal(failuresGuard.noSize?.id, 'art:gen-art-ppt-no-size')
  assert.equal('size' in failuresGuard.noSizeInput, false, 'channels without size capability receive no size field')
  assert.equal(failuresGuard.finalGenerateCalls, 5)
  console.log('Slide media browser checks passed')
} finally {
  await browser.close()
}
