// Real-Vue browser regression for slide canvas layout:
// - Selecting/deselecting image or shape keeps the canvas and slide bounding boxes unchanged.
// - Asset toolbar lives in a reserved row above the slide and never covers it.
// - Default zoom fits the smaller of available width/height with >=10px margins on all sides,
//   stays centered, follows window/sidebar/notes changes, and creates no scrollbars.
// - Short viewports and narrow screens fit completely below the manual 30% zoom floor.
// - Manual zoom can scroll to all four edges; double-clicking the percentage or the fit button restores auto-fit.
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
    const styles = getComputedStyle(canvas)
    return {
      canvas: box(canvas),
      paper: box(paper),
      slot: box(slot),
      bar: bar ? box(bar) : null,
      paddingX: (parseFloat(styles.paddingLeft) || 0) + (parseFloat(styles.paddingRight) || 0),
      paddingY: (parseFloat(styles.paddingTop) || 0) + (parseFloat(styles.paddingBottom) || 0),
      overflow: {
        scrollWidth: canvas.scrollWidth,
        clientWidth: canvas.clientWidth,
        scrollHeight: canvas.scrollHeight,
        clientHeight: canvas.clientHeight,
      },
    }
  })

  async function waitForFit(previousWidth) {
    await page.waitForFunction(prev => {
      const canvas = document.querySelector('.slide-canvas')
      const paper = document.querySelector('.slide-paper')
      if (!canvas || !paper) return false
      const c = canvas.getBoundingClientRect()
      const p = paper.getBoundingClientRect()
      const styles = getComputedStyle(canvas)
      const padX = (parseFloat(styles.paddingLeft) || 0) + (parseFloat(styles.paddingRight) || 0)
      const padY = (parseFloat(styles.paddingTop) || 0) + (parseFloat(styles.paddingBottom) || 0)
      const availW = canvas.clientWidth - padX
      const availH = canvas.clientHeight - padY
      if (availW <= 0 || availH <= 0 || p.width < 50) return false
      const scale = Math.min(availW / 960, availH / 540)
      const left = p.x - c.x
      const right = c.right - p.right
      const top = p.y - c.y
      const bottom = c.bottom - p.bottom
      const changed = prev == null || Math.abs(p.width - prev) > 1
      return changed
        && Math.abs(p.width - 960 * scale) < 1.5
        && Math.abs(p.height - 540 * scale) < 1.5
        && left >= 9.5 && right >= 9.5 && top >= 9.5 && bottom >= 9.5
        && Math.abs(left - right) < 1 && Math.abs(top - bottom) < 1
        && canvas.scrollWidth <= canvas.clientWidth + 1
        && canvas.scrollHeight <= canvas.clientHeight + 1
    }, previousWidth ?? null)
    await page.waitForTimeout(60)
  }

  function assertCloseBox(actual, expected, label) {
    for (const key of ['x', 'y', 'width', 'height']) {
      assert.ok(
        Math.abs(actual[key] - expected[key]) < 0.25,
        `${label}: ${key} changed from ${expected[key]} to ${actual[key]}`,
      )
    }
  }

  function assertFit(snapshot, label) {
    const { canvas, paper, slot, paddingX, paddingY, overflow } = snapshot
    const availableWidth = canvas.width - paddingX
    const availableHeight = canvas.height - paddingY
    const expectedScale = Math.min(availableWidth / 960, availableHeight / 540)
    const expectedWidth = 960 * expectedScale
    const expectedHeight = 540 * expectedScale
    assert.ok(
      Math.abs(paper.width - expectedWidth) < 1.25,
      `${label}: slide width ${paper.width} should follow min available ratio ${expectedWidth}`,
    )
    assert.ok(
      Math.abs(paper.height - expectedHeight) < 1.25,
      `${label}: slide height ${paper.height} should follow min available ratio ${expectedHeight}`,
    )
    assert.ok(paper.width <= availableWidth + 0.25, `${label}: slide must not exceed available width`)
    assert.ok(paper.height <= availableHeight + 0.25, `${label}: slide must not exceed available height`)
    const left = paper.x - canvas.x
    const right = canvas.right - paper.right
    const top = paper.y - canvas.y
    const bottom = canvas.bottom - paper.bottom
    for (const [side, margin] of [['left', left], ['right', right], ['top', top], ['bottom', bottom]]) {
      assert.ok(margin >= 9.5, `${label}: ${side} margin ${margin} should stay >= 10px`)
    }
    assert.ok(Math.abs(left - right) < 0.75, `${label}: slide should be centered horizontally (${left} vs ${right})`)
    assert.ok(Math.abs(top - bottom) < 0.75, `${label}: slide should be centered vertically (${top} vs ${bottom})`)
    assert.ok(Math.abs(paper.width / paper.height - 16 / 9) < 0.005, `${label}: slide must keep 16:9`)
    assert.ok(Math.abs(slot.height - 34) < 0.5, `${label}: asset toolbar slot height should stay 34px`)
    assert.ok(
      overflow.scrollWidth <= overflow.clientWidth + 1,
      `${label}: auto-fit should not create horizontal overflow`,
    )
    assert.ok(
      overflow.scrollHeight <= overflow.clientHeight + 1,
      `${label}: auto-fit should not create vertical overflow`,
    )
  }

  async function setZoomValue(percent) {
    await page.locator('.zoom-range').evaluate((el, value) => {
      el.value = String(value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }, percent)
    await page.waitForFunction(
      expected => document.querySelector('.zoom-value')?.textContent?.trim() === `${expected}%`,
      percent,
    )
    await page.waitForTimeout(80)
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

  // 1) Default fit-to-viewport: both axes fit, >=10px margins, centered, no scrolling.
  await waitForFit()
  const baseline = await measure()
  assertFit(baseline, 'initial fit')
  assert.equal(baseline.bar, null, 'no toolbar should render when nothing is selected')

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

  // 6) Window resize follows auto-fit and keeps centered >=10px margins.
  await page.setViewportSize({ width: 1180, height: 780 })
  await waitForFit(baseline.paper.width)
  const resized = await measure()
  assertFit(resized, 'resized fit')
  assert.ok(resized.paper.width < baseline.paper.width - 8, 'auto-fit should shrink with the window')

  // 7) Short viewport fits height too instead of keeping width-fit and scrolling by default.
  await page.setViewportSize({ width: 1180, height: 480 })
  await waitForFit(resized.paper.width)
  const shortViewport = await measure()
  assertFit(shortViewport, 'short viewport fit')
  const shortAvailableHeight = shortViewport.canvas.height - shortViewport.paddingY
  assert.ok(
    Math.abs(shortViewport.paper.height - shortAvailableHeight) < 1.25,
    'short viewport should be limited by available height',
  )
  assert.ok(shortViewport.paper.width < resized.paper.width - 8, 'short viewport should shrink slide width to fit height')
  const defaultScroll = await page.evaluate(() => {
    const canvas = document.querySelector('.slide-canvas')
    canvas.scrollTop = 60
    return { scrollTop: canvas.scrollTop, scrollLeft: canvas.scrollLeft }
  })
  assert.equal(defaultScroll.scrollTop, 0, 'auto-fit short viewport should not scroll vertically by default')
  assert.equal(defaultScroll.scrollLeft, 0, 'auto-fit short viewport should not scroll horizontally by default')

  // 8) Notes toggle resizes the canvas and refits while staying centered with no overflow.
  await page.locator('button[title="显示 / 隐藏备注"]').click()
  await page.waitForFunction(() => !document.querySelector('.notes-bar'))
  await waitForFit(shortViewport.paper.width)
  const notesHidden = await measure()
  assertFit(notesHidden, 'notes hidden fit')
  assert.ok(notesHidden.paper.height > shortViewport.paper.height + 8, 'hiding notes should let the fitted slide grow')
  assert.ok(notesHidden.paper.width > shortViewport.paper.width + 8, 'hiding notes should refit width to the taller canvas')

  await page.locator('button[title="显示 / 隐藏备注"]').click()
  await page.waitForSelector('.notes-bar')
  await waitForFit(notesHidden.paper.width)
  const notesShown = await measure()
  assertFit(notesShown, 'notes shown fit')
  assert.ok(
    Math.abs(notesShown.paper.width - shortViewport.paper.width) < 1.5,
    'showing notes again should restore the same fitted slide size',
  )

  // Restore a comfortable viewport before exercising manual zoom.
  await page.setViewportSize({ width: 1180, height: 780 })
  await waitForFit(notesShown.paper.width)
  const restoredViewport = await measure()
  assertFit(restoredViewport, 'restored viewport fit')

  // 9) Manual zoom keeps 16:9 and can scroll to all four slide edges.
  await setZoomValue(160)
  const manualZoom = await measure()
  assert.ok(manualZoom.paper.width > restoredViewport.paper.width + 5, 'manual zoom-in should enlarge the slide')
  assert.ok(
    Math.abs(manualZoom.paper.width - 960 * 160 / 100) < 1.25,
    'manual zoom percent should match rendered slide width',
  )
  assert.ok(Math.abs(manualZoom.paper.width / manualZoom.paper.height - 16 / 9) < 0.005, 'manual zoom must keep 16:9')
  const scrollEdges = await page.evaluate(() => {
    const box = el => {
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, right: r.right, bottom: r.bottom }
    }
    const canvas = document.querySelector('.slide-canvas')
    const paper = document.querySelector('.slide-paper')
    canvas.scrollLeft = 0
    canvas.scrollTop = 0
    const start = { canvas: box(canvas), paper: box(paper) }
    canvas.scrollLeft = canvas.scrollWidth - canvas.clientWidth
    canvas.scrollTop = canvas.scrollHeight - canvas.clientHeight
    const end = {
      canvas: box(canvas),
      paper: box(paper),
      scrollLeft: canvas.scrollLeft,
      scrollTop: canvas.scrollTop,
    }
    return { start, end }
  })
  assert.ok(scrollEdges.end.scrollLeft > 0, 'manual zoom-in should allow horizontal scrolling')
  assert.ok(scrollEdges.end.scrollTop > 0, 'manual zoom-in should allow vertical scrolling')
  assert.ok(scrollEdges.start.paper.x >= scrollEdges.start.canvas.x + 9.5, 'left slide edge should remain reachable')
  assert.ok(scrollEdges.start.paper.y >= scrollEdges.start.canvas.y + 9.5, 'top slide edge should remain reachable')
  assert.ok(scrollEdges.end.paper.right <= scrollEdges.end.canvas.right + 0.5, 'right slide edge should be reachable')
  assert.ok(scrollEdges.end.paper.bottom <= scrollEdges.end.canvas.bottom + 0.5, 'bottom slide edge should be reachable')

  // 10) Double-clicking the zoom percentage restores auto-fit and removes overflow.
  await page.locator('.zoom-value').dblclick()
  await waitForFit(manualZoom.paper.width)
  const doubleClickFit = await measure()
  assertFit(doubleClickFit, 'double-click restore fit')
  assert.ok(
    Math.abs(doubleClickFit.paper.width - restoredViewport.paper.width) < 1.5,
    'double-click restore should return to fitted slide size',
  )
  const resetScroll = await page.evaluate(() => {
    const canvas = document.querySelector('.slide-canvas')
    return { scrollLeft: canvas.scrollLeft, scrollTop: canvas.scrollTop }
  })
  assert.equal(resetScroll.scrollLeft, 0, 'restored fit should reset horizontal scroll')
  assert.equal(resetScroll.scrollTop, 0, 'restored fit should reset vertical scroll')

  // 11) Fit button also restores auto-fit after manual zoom.
  await setZoomValue(140)
  const manualAgain = await measure()
  assert.ok(manualAgain.paper.width > restoredViewport.paper.width + 5, 'manual zoom should still work before button restore')
  await page.locator('button[title="适应窗口"]').click()
  await waitForFit(manualAgain.paper.width)
  const buttonFit = await measure()
  assertFit(buttonFit, 'button restore fit')
  assert.ok(
    Math.abs(buttonFit.paper.width - restoredViewport.paper.width) < 1.5,
    'fit button restore should return to fitted slide size',
  )

  // 12) Narrow screens fit below the manual 30% floor without default overflow; manual zoom still scrolls.
  await page.setViewportSize({ width: 760, height: 700 })
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.slide-canvas')
    return canvas && canvas.getBoundingClientRect().width < 400
  })
  await waitForFit(buttonFit.paper.width)
  const narrow = await measure()
  assertFit(narrow, 'narrow screen fit')
  const narrowZoom = Number((await page.locator('.zoom-value').innerText()).replace('%', '').trim())
  assert.ok(narrowZoom < 30, `narrow default fit should go below manual 30% floor (got ${narrowZoom}%)`)
  assert.ok(
    Math.abs(narrow.paper.width - (narrow.canvas.width - narrow.paddingX)) < 1.25,
    'narrow screen should fit available width completely',
  )

  await setZoomValue(Math.max(60, Math.ceil(narrowZoom) + 30))
  const narrowManual = await measure()
  assert.ok(
    narrowManual.overflow.scrollWidth > narrowManual.overflow.clientWidth + 20,
    'manual zoom on narrow screen should expose horizontal scrolling',
  )
  const scrolledLeft = await page.evaluate(() => {
    const canvas = document.querySelector('.slide-canvas')
    canvas.scrollLeft = 80
    return canvas.scrollLeft
  })
  assert.ok(scrolledLeft > 0, 'narrow canvas should scroll horizontally when manually zoomed')
  await page.locator('.zoom-value').dblclick()
  await waitForFit(narrowManual.paper.width)
  const narrowRestored = await measure()
  assertFit(narrowRestored, 'narrow restored fit')

  console.log('Slide canvas layout browser checks passed')
} finally {
  await browser.close()
}
