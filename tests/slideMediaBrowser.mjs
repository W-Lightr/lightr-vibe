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
  console.log('Slide media browser checks passed')
} finally {
  await browser.close()
}
