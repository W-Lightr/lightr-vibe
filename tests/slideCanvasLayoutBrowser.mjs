// Real-Vue browser regression for slide canvas layout:
// - Selecting/deselecting image or shape keeps the canvas and slide bounding boxes unchanged.
// - Asset toolbar lives in a reserved row above the slide and never covers it.
// - Default zoom fits available width with 10px left/right margins, keeps 16:9 and follows window resize.
// - Short viewports scroll vertically; manual zoom stays usable and narrow screens scroll horizontally.
// Run against a clean Vite server: node tests/slideCanvasLayoutBrowser.mjs [port]
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const port = process.argv[2] || '1420'
const origin = `http://localhost:${port}`
const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.on('pageerror', err => console.error('[pageerror]', err.message))
  page.setDefaultTimeout(20000)

  // Only serve the local Vite dev server; block any external network call.
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/office') {
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html><body></body></html>',
      })
    }
    return route.continue()
  })
  await page.goto(`${origin}/office`)

  // Inject Tauri internals before importing any module so services stay on mocked IPC paths.
  await page.evaluate(() => {
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
    window.__TAURI_INTERNALS__ = { invoke: async () => null, transformCallback: () => 1 }
  })

  await page.evaluate(async () => {
    await import('/src/assets/main.css')

    const canvas = document.createElement('canvas')
    canvas.width = 240
    canvas.height = 160
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#0f766e'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = '#ffffff'
    ctx.beginPath()
    ctx.arc(170, 60, 30, 0, Math.PI * 2)
    ctx.fill()
    const photo = canvas.toDataURL('image/png')
    const clone = v => (v === null || v === undefined ? v : JSON.parse(JSON.stringify(v)))

    const docId = 'slide-layout-test'
    const draftKey = `lightr.office.slideDraft.v2.${docId}`
    const slides = [
      {
        id: 'slide-1',
        title: '布局验收',
        background: '#ffffff',
        notes: '',
        elements: [
          { id: 'text-1', x: 64, y: 28, width: 800, text: '画布布局验收', fontSize: 32, fill: '#171717' },
        ],
        images: [
          { id: 'img-1', src: photo, x: 120, y: 110, width: 220, height: 140, opacity: 1 },
        ],
        shapes: [
          {
            id: 'shape-1',
            kind: 'rect',
            x: 520,
            y: 150,
            width: 220,
            height: 150,
            fill: '#185abd',
            stroke: '#ffffff',
            strokeWidth: 1,
            opacity: 1,
          },
        ],
        layerOrder: ['shape-1', 'img-1'],
      },
    ]
    localStorage.setItem(draftKey, JSON.stringify({
      version: 1,
      slides: clone(slides),
      activeSlideId: 'slide-1',
      updatedAt: Date.now(),
    }))

    const server = {
      deckId: 'office-slide-' + docId,
      slides: clone(slides),
      activeSlideId: 'slide-1',
      revision: 1,
      updatedAt: Date.now(),
      design: null,
    }
    const snap = () => ({
      deckId: server.deckId,
      slides: clone(server.slides),
      activeSlideId: server.activeSlideId,
      revision: server.revision,
      updatedAt: server.updatedAt,
      design: clone(server.design),
    })
    const bump = () => {
      server.revision += 1
      server.updatedAt = Math.max(Date.now(), server.updatedAt + 1)
    }

    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === 'plugin:event|listen') return 1
      if (cmd === 'plugin:event|unlisten') return null
      if (cmd === 'plugin:dialog|save') return 'mock.pptx'
      if (cmd === 'plugin:path|resolve_directory') return 'C:/mock-home'
      if (cmd.startsWith('plugin:')) return null
      if (cmd === 'image_settings_get') return { agentToolsEnabled: false }
      if (cmd === 'image_channels') return []
      if (cmd === 'image_history') return []
      if (cmd === 'slide_deck_register' || (cmd === 'slide_deck_update' && !args.expectedSlides)) {
        if (JSON.stringify(server.slides) !== JSON.stringify(args.slides)) {
          server.slides = clone(args.slides)
          bump()
        }
        server.activeSlideId = args.activeSlideId
        return snap()
      }
      if (cmd === 'slide_deck_update' && args.expectedSlides) {
        if (JSON.stringify(server.slides) !== JSON.stringify(args.expectedSlides)) {
          throw new Error('conflict:update')
        }
        server.slides = clone(args.slides)
        server.activeSlideId = args.activeSlideId
        bump()
        return snap()
      }
      if (cmd === 'slide_deck_get') return snap()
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
      prompt: async () => ({ stopReason: 'end_turn' }),
    })
    lightrAgentService.complete = async () => ({ text: JSON.stringify({ pages: [] }) })

    const { default: Editor } = await import('/src/views/office/components/SlideEditor.vue')
    const depUrl = name => performance.getEntriesByType('resource').find(r => r.name.includes('/deps/' + name + '.js')).name
    const { createApp, h } = await import(depUrl('vue'))
    const { createPinia } = await import(depUrl('pinia'))
    const { NMessageProvider } = await import(depUrl('naive-ui'))

    const root = document.createElement('div')
    root.id = 'slide-layout-root'
    root.style.cssText = 'width:100vw;height:100vh;display:flex;flex-direction:column;overflow:hidden'
    document.body.appendChild(root)
    createApp({
      render: () => h(NMessageProvider, null, {
        default: () => h(Editor, { active: true, docId, title: '布局验收' }),
      }),
    }).use(createPinia()).mount(root)
  })

  await page.waitForSelector('.slide-paper canvas')
  await page.waitForFunction(() => !document.querySelector('.restore-overlay'))
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.slide-canvas')
    const paper = document.querySelector('.slide-paper')
    if (!canvas || !paper) return false
    const c = canvas.getBoundingClientRect()
    const p = paper.getBoundingClientRect()
    return p.width > 100
      && Math.abs(c.width - p.width - 20) < 1.5
      && Math.abs(p.x - c.x - 10) < 1.5
  })
  await page.waitForTimeout(200)

  const measure = () => page.evaluate(() => {
    const box = el => {
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }
    }
    const canvas = document.querySelector('.slide-canvas')
    const paper = document.querySelector('.slide-paper')
    const slot = document.querySelector('.asset-bar-slot')
    const bar = document.querySelector('.asset-bar')
    if (!canvas || !paper || !slot) throw new Error('slide layout elements missing')
    return {
      canvas: box(canvas),
      paper: box(paper),
      slot: box(slot),
      bar: bar ? box(bar) : null,
      overflow: {
        scrollWidth: canvas.scrollWidth,
        clientWidth: canvas.clientWidth,
        scrollHeight: canvas.scrollHeight,
        clientHeight: canvas.clientHeight,
      },
    }
  })

  function assertCloseBox(actual, expected, label) {
    for (const key of ['x', 'y', 'width', 'height']) {
      assert.ok(
        Math.abs(actual[key] - expected[key]) < 0.25,
        `${label}: ${key} changed from ${expected[key]} to ${actual[key]}`,
      )
    }
  }

  function assertFit(snapshot, label) {
    const { canvas, paper, slot } = snapshot
    const left = paper.x - canvas.x
    const right = canvas.right - paper.right
    assert.ok(Math.abs(left - 10) < 0.75, `${label}: left margin ${left} should be 10px`)
    assert.ok(Math.abs(right - 10) < 0.75, `${label}: right margin ${right} should be 10px`)
    assert.ok(Math.abs(canvas.width - paper.width - 20) < 1.25, `${label}: slide width should fill available width minus 20px`)
    assert.ok(Math.abs(paper.width / paper.height - 16 / 9) < 0.005, `${label}: slide must keep 16:9`)
    assert.ok(Math.abs(slot.height - 34) < 0.5, `${label}: asset toolbar slot height should stay 34px`)
  }

  async function clickSlidePoint(x, y) {
    const paperBox = await page.locator('.slide-paper').boundingBox()
    assert.ok(paperBox, 'slide paper must be visible')
    await page.mouse.click(
      paperBox.x + (x / 960) * paperBox.width,
      paperBox.y + (y / 540) * paperBox.height,
    )
  }

  async function clickEmptyCanvas() {
    const canvasBox = await page.locator('.slide-canvas').boundingBox()
    assert.ok(canvasBox, 'slide canvas must be visible')
    await page.mouse.click(canvasBox.x + 4, canvasBox.y + canvasBox.height / 2)
  }

  async function waitForToolbar(title) {
    await page.locator('.asset-bar').waitFor({ state: 'visible' })
    await page.waitForFunction(
      expected => document.querySelector('.asset-bar .asset-title')?.textContent?.trim() === expected,
      title,
    )
  }

  async function waitForNoToolbar() {
    await page.waitForFunction(() => !document.querySelector('.asset-bar'))
  }

  // 1) Default fit-to-width: 10px side margins, 16:9, no toolbar, no horizontal overflow.
  const baseline = await measure()
  assertFit(baseline, 'initial fit')
  assert.equal(baseline.bar, null, 'no toolbar should render when nothing is selected')
  assert.ok(
    baseline.overflow.scrollWidth <= baseline.overflow.clientWidth + 1,
    'auto-fit should not create horizontal overflow',
  )

  // 2) Select image -> toolbar appears but canvas/slide geometry stays identical.
  await clickSlidePoint(230, 180)
  await waitForToolbar('图片')
  const imageSelected = await measure()
  assert.ok(imageSelected.bar, 'image toolbar should be visible')
  assertCloseBox(imageSelected.canvas, baseline.canvas, 'image selected canvas')
  assertCloseBox(imageSelected.paper, baseline.paper, 'image selected paper')
  assertCloseBox(imageSelected.slot, baseline.slot, 'image selected slot')
  assert.ok(imageSelected.bar.bottom <= imageSelected.canvas.y + 0.5, 'image toolbar must stay above canvas')
  assert.ok(imageSelected.bar.bottom <= imageSelected.paper.y + 0.5, 'image toolbar must not cover slide')
  assertFit(imageSelected, 'image selected fit')

  // 3) Cancel image selection -> geometry still identical.
  await clickEmptyCanvas()
  await waitForNoToolbar()
  const imageCleared = await measure()
  assert.equal(imageCleared.bar, null)
  assertCloseBox(imageCleared.canvas, baseline.canvas, 'image cleared canvas')
  assertCloseBox(imageCleared.paper, baseline.paper, 'image cleared paper')
  assertCloseBox(imageCleared.slot, baseline.slot, 'image cleared slot')

  // 4) Select shape -> same stable geometry and non-overlapping toolbar.
  await clickSlidePoint(630, 225)
  await waitForToolbar('形状')
  const shapeSelected = await measure()
  assert.ok(shapeSelected.bar, 'shape toolbar should be visible')
  assertCloseBox(shapeSelected.canvas, baseline.canvas, 'shape selected canvas')
  assertCloseBox(shapeSelected.paper, baseline.paper, 'shape selected paper')
  assertCloseBox(shapeSelected.slot, baseline.slot, 'shape selected slot')
  assert.ok(shapeSelected.bar.bottom <= shapeSelected.canvas.y + 0.5, 'shape toolbar must stay above canvas')
  assert.ok(shapeSelected.bar.bottom <= shapeSelected.paper.y + 0.5, 'shape toolbar must not cover slide')

  // 5) Cancel shape selection -> geometry still identical.
  await clickEmptyCanvas()
  await waitForNoToolbar()
  const shapeCleared = await measure()
  assert.equal(shapeCleared.bar, null)
  assertCloseBox(shapeCleared.canvas, baseline.canvas, 'shape cleared canvas')
  assertCloseBox(shapeCleared.paper, baseline.paper, 'shape cleared paper')
  assertCloseBox(shapeCleared.slot, baseline.slot, 'shape cleared slot')

  // 6) Window resize follows auto-fit width and keeps 10px margins.
  await page.setViewportSize({ width: 1180, height: 780 })
  await page.waitForFunction(prevWidth => {
    const canvas = document.querySelector('.slide-canvas')
    const paper = document.querySelector('.slide-paper')
    if (!canvas || !paper) return false
    const c = canvas.getBoundingClientRect()
    const p = paper.getBoundingClientRect()
    return Math.abs(p.width - prevWidth) > 8
      && Math.abs(c.width - p.width - 20) < 1.5
      && Math.abs(p.x - c.x - 10) < 1.5
  }, baseline.paper.width)
  const resized = await measure()
  assertFit(resized, 'resized fit')
  assert.ok(resized.paper.width < baseline.paper.width - 8, 'auto-fit should shrink with the window')

  // 7) Short viewport keeps fit width and allows vertical scrolling without horizontal overflow.
  await page.setViewportSize({ width: 1180, height: 480 })
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.slide-canvas')
    return canvas && canvas.scrollHeight > canvas.clientHeight + 1
  })
  const shortViewport = await measure()
  assertFit(shortViewport, 'short viewport fit')
  assert.ok(
    shortViewport.overflow.scrollHeight > shortViewport.overflow.clientHeight + 1,
    'short viewport should allow vertical scrolling',
  )
  assert.ok(
    shortViewport.overflow.scrollWidth <= shortViewport.overflow.clientWidth + 1,
    'auto-fit should not add horizontal scroll on short viewports',
  )
  const scrolledTop = await page.evaluate(() => {
    const canvas = document.querySelector('.slide-canvas')
    canvas.scrollTop = 60
    return canvas.scrollTop
  })
  assert.ok(scrolledTop > 0, 'short viewport should scroll vertically')

  // Restore a comfortable viewport before exercising manual zoom.
  await page.setViewportSize({ width: 1180, height: 780 })
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.slide-canvas')
    return canvas && canvas.scrollHeight <= canvas.clientHeight + 1
  })
  const restoredViewport = await measure()
  assertFit(restoredViewport, 'restored viewport fit')

  // 8) Manual zoom works and keeps 16:9.
  const zoomBefore = (await page.locator('.zoom-value').innerText()).trim()
  await page.locator('button[title="放大"]').click()
  await page.waitForFunction(prev => {
    const label = document.querySelector('.zoom-value')?.textContent?.trim()
    return label && label !== prev
  }, zoomBefore)
  await page.waitForTimeout(100)
  const manualZoom = await measure()
  const zoomPercent = Number((await page.locator('.zoom-value').innerText()).replace('%', '').trim())
  assert.ok(manualZoom.paper.width > restoredViewport.paper.width + 5, 'manual zoom-in should enlarge the slide')
  assert.ok(
    Math.abs(manualZoom.paper.width - 960 * zoomPercent / 100) < 1.25,
    'manual zoom percent should match rendered slide width',
  )
  assert.ok(Math.abs(manualZoom.paper.width / manualZoom.paper.height - 16 / 9) < 0.005, 'manual zoom must keep 16:9')

  // 9) Narrow screens keep horizontal scrolling available instead of covering or clipping tools.
  await page.setViewportSize({ width: 760, height: 700 })
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.slide-canvas')
    return canvas && canvas.getBoundingClientRect().width < 400
  })
  const narrow = await measure()
  assert.ok(
    narrow.overflow.scrollWidth > narrow.overflow.clientWidth + 20,
    'narrow screen should expose horizontal scrolling',
  )
  const scrolledLeft = await page.evaluate(() => {
    const canvas = document.querySelector('.slide-canvas')
    canvas.scrollLeft = 80
    return canvas.scrollLeft
  })
  assert.ok(scrolledLeft > 0, 'narrow canvas should scroll horizontally')

  console.log('Slide canvas layout browser checks passed')
} finally {
  await browser.close()
}
