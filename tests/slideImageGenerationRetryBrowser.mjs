// Mocked IPC browser regression for PPT AI image generation:
// - HTTP 500 failed job preserves safe model/HTTP/advice details instead of "没有可用图片".
// - Failed or ambiguous submissions are never auto-retried / double-billed.
// - Explicit retry submits a fresh task id with Studio-equivalent landscape size and inserts the image.
// Run against a clean Vite server: node tests/slideImageGenerationRetryBrowser.mjs [port]
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'

const port = process.argv[2] || '1420'
const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  page.on('pageerror', err => console.error('[pageerror]', err.message))
  page.setDefaultTimeout(20000)

  await page.route('**/office', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html><body></body></html>',
  }))
  await page.goto(`http://localhost:${port}/office`)

  // Inject Tauri internals BEFORE importing any module so imageStudio.ts selects real IPC paths.
  await page.evaluate(() => {
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
    window.__TAURI_INTERNALS__ = { invoke: async () => null, transformCallback: () => 1 }
  })

  await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 1024
    canvas.height = 576
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#0f766e'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = '#ffffff'
    ctx.beginPath()
    ctx.arc(700, 220, 110, 0, Math.PI * 2)
    ctx.fill()
    const photo = canvas.toDataURL('image/png')
    const clone = v => (v === null || v === undefined ? v : JSON.parse(JSON.stringify(v)))

    const docId = 'image-retry-test'
    const draftKey = `lightr.office.slideDraft.v2.${docId}`
    const slides = [
      {
        id: 'slide-1', title: '第一页', background: '#ffffff', notes: '',
        elements: [{ id: 'text-1', x: 64, y: 56, width: 800, text: '封面标题', fontSize: 42, fill: '#171717' }],
      },
      {
        id: 'slide-2', title: '第二页', background: '#ffffff', notes: '',
        elements: [{ id: 'text-2', x: 64, y: 56, width: 800, text: '内容标题', fontSize: 32, fill: '#171717' }],
      },
    ]
    localStorage.setItem(draftKey, JSON.stringify({
      version: 1, slides: clone(slides), activeSlideId: 'slide-2', updatedAt: Date.now(),
    }))

    const server = {
      deckId: 'office-slide-' + docId,
      slides: clone(slides),
      activeSlideId: 'slide-2',
      revision: 1,
      updatedAt: Date.now(),
      design: null,
    }
    const snap = () => ({
      deckId: server.deckId, slides: clone(server.slides), activeSlideId: server.activeSlideId,
      revision: server.revision, updatedAt: server.updatedAt, design: clone(server.design),
    })
    const bump = () => {
      server.revision += 1
      server.updatedAt = Math.max(Date.now(), server.updatedAt + 1)
    }
    const channel = {
      id: 'ch-ppt-size', name: '示例渠道', baseUrl: 'https://api.example.invalid/v1',
      model: 'gpt-image-2.5-flare', models: ['gpt-image-2.5-flare'],
      enabled: true, isDefault: true, hasKey: true, capabilities: ['size', 'quality'],
    }
    const state = {
      photo, channel, server,
      genCalls: 0, genInputs: [], searchCalls: 0,
      studioJobs: [], acpPrompts: [],
    }
    window.__t = state
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === 'plugin:event|listen') return 1
      if (cmd === 'plugin:event|unlisten') return null
      if (cmd === 'plugin:dialog|save') return 'mock.pptx'
      if (cmd === 'plugin:path|resolve_directory') return 'C:/mock-home'
      if (cmd.startsWith('plugin:')) return null
      if (cmd === 'image_settings_get') return { agentToolsEnabled: true }
      if (cmd === 'image_channels') return [clone(channel)]
      if (cmd === 'image_history') return clone(state.studioJobs)
      if (cmd === 'image_generate') {
        state.genCalls += 1
        const input = clone(args.input)
        state.genInputs.push(input)
        const failed = state.genCalls === 1
        const job = {
          ...input,
          channelName: channel.name,
          model: input.model,
          prompt: input.prompt,
          createdAt: Date.now(),
          source: 'studio',
          status: failed ? 'failed' : 'succeeded',
          ...(failed
            ? { error: '图片服务请求失败（HTTP 500）', images: [] }
            : { images: [{ id: 'gen-' + input.id, path: 'generated.png', favorite: false }] }),
        }
        state.studioJobs.unshift(job)
        return clone(job)
      }
      if (cmd === 'image_read') return state.photo
      if (cmd === 'image_search') {
        state.searchCalls += 1
        return []
      }
      if (cmd === 'image_fetch') return { dataUrl: state.photo, mime: 'image/png', bytes: 1024, cached: false }
      if (cmd === 'slide_deck_register' || (cmd === 'slide_deck_update' && !args.expectedSlides)) {
        if (JSON.stringify(server.slides) !== JSON.stringify(args.slides)) {
          server.slides = clone(args.slides)
          bump()
        }
        server.activeSlideId = args.activeSlideId
        return snap()
      }
      if (cmd === 'slide_deck_update' && args.expectedSlides) {
        if (JSON.stringify(server.slides) !== JSON.stringify(args.expectedSlides)) throw new Error('conflict:update')
        server.slides = clone(args.slides)
        server.activeSlideId = args.activeSlideId
        bump()
        return snap()
      }
      if (cmd === 'slide_deck_get') return snap()
      if (cmd === 'slide_deck_apply_pages') {
        const req = clone(args.request)
        const p = clone(req.pages[0])
        if (req.mode === 'replace') {
          const i = server.slides.findIndex(s => s.id === req.targetSlideId)
          if (i >= 0) server.slides[i] = p
        } else if (req.mode === 'replace_placeholder') {
          server.slides = [p]
        }
        if (req.design) server.design = clone(req.design)
        server.activeSlideId = p.id
        bump()
        return {
          state: snap(), applied: true, operationId: req.operationId,
          revision: server.revision, affectedSlideIds: [p.id],
        }
      }
      if (cmd === 'slide_deck_undo') {
        bump()
        return snap()
      }
      if (cmd === 'slide_design_pending') return []
      if (cmd === 'slide_deck_save_design' || cmd === 'slide_deck_activate' ||
        cmd === 'slide_design_ack' || cmd === 'slide_design_complete') return null
      if (cmd === 'slide_deck_active') return snap()
      return null
    }

    const { engineService } = await import('/src/services/engineService.ts')
    const { acpService } = await import('/src/services/acpService.ts')
    const { lightrAgentService } = await import('/src/services/lightrAgentService.ts')
    engineService.list = async () => [{ agentType: 'lightr_agent', name: 'Lightr', enabled: true, available: true }]
    engineService.defaultGet = async () => 'lightr_agent'
    localStorage.setItem('lightr.workspace.office.defaultAgent', 'lightr_agent')
    Object.assign(acpService, {
      connect: async () => ({ status: 'ready' }),
      status: async () => ({ status: 'ready' }),
      disconnect: async () => undefined,
      sessionNew: async () => ({ sessionId: 'acp-' + Math.random().toString(36).slice(2, 8) }),
      sessionLoad: async (_c, sessionId) => ({ sessionId }),
      prompt: async (_c, _s, text) => {
        state.acpPrompts.push(String(text))
        return { stopReason: 'end_turn' }
      },
    })
    lightrAgentService.complete = async () => ({ text: JSON.stringify({ pages: [] }) })

    const { default: Editor } = await import('/src/views/office/components/SlideEditor.vue')
    const depUrl = name => performance.getEntriesByType('resource').find(r => r.name.includes('/deps/' + name + '.js')).name
    const { createApp, h } = await import(depUrl('vue'))
    const { createPinia } = await import(depUrl('pinia'))
    const { NMessageProvider } = await import(depUrl('naive-ui'))
    createApp({
      render: () => h(NMessageProvider, null, {
        default: () => h(Editor, { active: true, docId, title: '演示' }),
      }),
    }).use(createPinia()).mount(document.body.appendChild(document.createElement('div')))
  })

  const chat = page.locator('textarea[placeholder*="演示内容"]')
  await chat.waitFor()
  await chat.fill('给第 2 页右侧加一张狐狸图片')
  await page.locator('button[title="发送"]:not([disabled])').waitFor()
  await chat.press('Enter')

  const card = page.locator('[data-slide-image-edit]')
  await card.waitFor()
  await card.getByRole('checkbox', { name: 'SVG 插画' }).uncheck()
  await card.getByRole('checkbox', { name: 'AI 生图' }).check()
  await card.getByRole('button', { name: '插入图片', exact: true }).click()

  const failure = card.locator('[data-slide-image-failure]')
  await failure.waitFor()
  const failureText = await failure.innerText()
  assert.match(failureText, /AI 生图失败/)
  assert.match(failureText, /模型 gpt-image-2\.5-flare/)
  assert.match(failureText, /HTTP 500/)
  assert.match(failureText, /建议：/)
  assert.doesNotMatch(failureText, /没有可用图片/)

  const retryBox = card.locator('[data-slide-image-retry]')
  assert.equal(await retryBox.isVisible(), true)
  assert.match(await retryBox.innerText(), /可能再次产生费用|可能再次计费/)
  const retryButton = card.locator('[data-slide-image-retry-button]')
  assert.match(await retryButton.innerText(), /重新生图（可能再次计费）/)

  await page.waitForTimeout(250)
  let state = await page.evaluate(() => ({
    genCalls: window.__t.genCalls,
    genInputs: window.__t.genInputs,
    searchCalls: window.__t.searchCalls,
    slide: JSON.parse(localStorage.getItem('lightr.office.slideDraft.v2.image-retry-test')).slides[1],
  }))
  assert.equal(state.genCalls, 1, 'HTTP 500 must not be auto-retried')
  assert.equal(state.searchCalls, 0, 'AI-only source must not call web image search')
  assert.equal((state.slide.images ?? []).length, 0, 'failed generation must not insert an image')
  assert.match(state.genInputs[0].id, /^ppt-picture-/)
  assert.equal(state.genInputs[0].channelId, 'ch-ppt-size')
  assert.equal(state.genInputs[0].model, 'gpt-image-2.5-flare')
  assert.equal(state.genInputs[0].size, '1024x576')
  assert.equal(state.genInputs[0].quality, 'auto')
  assert.equal(state.genInputs[0].n, 1)

  await retryButton.click()
  await card.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => (
    JSON.parse(localStorage.getItem('lightr.office.slideDraft.v2.image-retry-test')).slides[1].images ?? []
  ).length === 1)
  await page.waitForTimeout(150)
  state = await page.evaluate(() => ({
    genCalls: window.__t.genCalls,
    genInputs: window.__t.genInputs,
    searchCalls: window.__t.searchCalls,
    slide: JSON.parse(localStorage.getItem('lightr.office.slideDraft.v2.image-retry-test')).slides[1],
    body: document.body.innerText,
  }))
  assert.equal(state.genCalls, 2, 'only the explicit retry click submits one new job')
  assert.equal(state.searchCalls, 0)
  assert.match(state.genInputs[1].id, /^ppt-picture-/)
  assert.notEqual(state.genInputs[0].id, state.genInputs[1].id, 'retry must use a fresh task id')
  assert.equal(state.genInputs[1].model, 'gpt-image-2.5-flare')
  assert.equal(state.genInputs[1].size, '1024x576')
  assert.equal(state.genInputs[1].quality, 'auto')
  assert.equal(state.slide.images.length, 1)
  assert.match(state.slide.images[0].src, /^data:image\/png;base64,/)
  assert.match(state.slide.images[0].credit, /AI 生图 · gpt-image-2\.5-flare/)
  assert.match(state.body, /AI 生图 · gpt-image-2\.5-flare/)
  console.log('Slide AI image failure and explicit retry browser checks passed')
} finally {
  await browser.close()
}
