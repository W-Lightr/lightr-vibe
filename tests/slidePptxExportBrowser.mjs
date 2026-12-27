// Real-Vue browser regression for PPTX text export:
// - Page text and SmartArt text boxes have zero internal padding.
// - Short numeric agenda labels (01..06) are single-line wrap="none".
// - Normal body text keeps wrap="square" and explicit newlines as separate editable paragraphs.
// Run against a clean Vite server: node tests/slidePptxExportBrowser.mjs [port]
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import JSZip from 'jszip'

const port = process.argv[2] || '1420'
const origin = `http://localhost:${port}`
const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.on('pageerror', err => console.error('[pageerror]', err.message))
  page.setDefaultTimeout(20000)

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

  await page.evaluate(() => {
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
    window.__TAURI_INTERNALS__ = { invoke: async () => null, transformCallback: () => 1 }
  })

  await page.evaluate(async () => {
    await import('/src/assets/main.css')
    const clone = v => (v === null || v === undefined ? v : JSON.parse(JSON.stringify(v)))

    const docId = 'slide-pptx-export-test'
    const draftKey = `lightr.office.slideDraft.v2.${docId}`
    const numbers = ['01', '02', '03', '04', '05', '06']
    const slides = [
      {
        id: 'slide-1',
        title: '议程导出验收',
        background: '#ffffff',
        notes: '',
        elements: [
          ...numbers.map((text, index) => ({
            id: `num-${text}`,
            x: 72,
            y: 96 + index * 64,
            width: 30,
            text,
            fontSize: 26,
            bold: true,
            fill: '#171717',
            fontFamily: 'Arial',
            align: 'left',
          })),
          {
            id: 'body-1',
            x: 200,
            y: 96,
            width: 520,
            text: '议程正文第一行\n议程正文第二行',
            fontSize: 22,
            fill: '#171717',
            fontFamily: 'Arial',
            align: 'left',
          },
        ],
        smartarts: [
          {
            id: 'smartart-1',
            x: 220,
            y: 330,
            width: 620,
            height: 150,
            kind: 'list',
            fontSize: 18,
            nodes: [
              { title: '01', desc: '流程说明上行\n流程说明下行' },
              { title: '02', desc: '第二项说明' },
            ],
          },
        ],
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
    window.savedPptx = null
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === 'plugin:event|listen') return 1
      if (cmd === 'plugin:event|unlisten') return null
      if (cmd === 'plugin:dialog|save') return 'mock.pptx'
      if (cmd === 'plugin:path|resolve_directory') return 'C:/mock-home'
      if (cmd === 'fs_write_binary') {
        window.savedPptx = args.bytes
        return null
      }
      if (cmd.startsWith('plugin:')) return null
      if (cmd === 'image_settings_get') return { agentToolsEnabled: false }
      if (cmd === 'image_channels' || cmd === 'image_history') return []
      if (cmd === 'slide_deck_register' || (cmd === 'slide_deck_update' && !args.expectedSlides)) {
        server.slides = clone(args.slides)
        server.activeSlideId = args.activeSlideId
        return snap()
      }
      if (cmd === 'slide_deck_update' && args.expectedSlides) {
        server.slides = clone(args.slides)
        server.activeSlideId = args.activeSlideId
        server.revision += 1
        return snap()
      }
      if (cmd === 'slide_deck_get' || cmd === 'slide_deck_active') return snap()
      if (cmd === 'slide_design_pending') return []
      if (cmd === 'slide_deck_save_design' || cmd === 'slide_deck_activate' ||
        cmd === 'slide_design_ack' || cmd === 'slide_design_complete') return null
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
    root.id = 'slide-pptx-export-root'
    root.style.cssText = 'width:100vw;height:100vh;display:flex;flex-direction:column;overflow:hidden'
    document.body.appendChild(root)
    createApp({
      render: () => h(NMessageProvider, null, {
        default: () => h(Editor, { active: true, docId, title: '议程导出验收' }),
      }),
    }).use(createPinia()).mount(root)
  })

  await page.waitForSelector('.slide-paper canvas')
  await page.waitForFunction(() => !document.querySelector('.restore-overlay'))
  await page.getByRole('button', { name: '文件', exact: true }).click()
  await page.getByText(/^导出 /).first().click()
  await page.waitForFunction(() => window.savedPptx?.length > 0)

  const bytes = Uint8Array.from(await page.evaluate(() => window.savedPptx))
  const zip = await JSZip.loadAsync(bytes)
  const slideXml = await zip.file('ppt/slides/slide1.xml').async('text')
  const textShapes = [...slideXml.matchAll(/<p:sp>([\s\S]*?)<\/p:sp>/g)]
    .map(match => {
      const xml = match[1]
      const text = [...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)]
        .map(m => m[1])
        .join('')
        .replaceAll('&amp;', '&')
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
      const bodyPr = xml.match(/<a:bodyPr\b[^>]*>/)?.[0] ?? ''
      const paragraphs = (xml.match(/<a:p>/g) ?? []).length
      return { text, bodyPr, paragraphs }
    })
    .filter(shape => shape.text.length > 0)

  assert.ok(textShapes.length >= 10, 'page text and SmartArt text should export as native editable shapes')

  for (const shape of textShapes) {
    for (const attr of ['lIns', 'tIns', 'rIns', 'bIns']) {
      assert.match(
        shape.bodyPr,
        new RegExp(`\\b${attr}="0"`),
        `shape "${shape.text.slice(0, 20)}" should have zero ${attr}: ${shape.bodyPr}`,
      )
    }
  }

  const numericShapes = textShapes.filter(shape => /^\d{1,3}$/.test(shape.text))
  assert.ok(numericShapes.length >= 8, 'six page labels plus SmartArt numeric labels should all be exported')
  for (const label of ['01', '02', '03', '04', '05', '06']) {
    const matches = numericShapes.filter(shape => shape.text === label)
    assert.ok(matches.length >= 1, `agenda label ${label} should export as native text`)
  }
  for (const shape of numericShapes) {
    assert.match(shape.bodyPr, /\bwrap="none"/, `short label ${shape.text} must disable wrapping: ${shape.bodyPr}`)
    assert.equal(shape.paragraphs, 1, `short label ${shape.text} should remain a single paragraph`)
  }

  const pageBody = textShapes.find(shape => shape.text.includes('议程正文第一行'))
  assert.ok(pageBody, 'multi-line page body text should be exported')
  assert.match(pageBody.bodyPr, /\bwrap="square"/, 'normal page body text must keep automatic wrapping')
  assert.ok(pageBody.text.includes('议程正文第二行'), 'explicit page line break text should be preserved')
  assert.ok(pageBody.paragraphs >= 2, 'explicit page newline should become multiple editable paragraphs')

  const smartArtBody = textShapes.find(shape => shape.text.includes('流程说明上行'))
  assert.ok(smartArtBody, 'multi-line SmartArt description should be exported')
  assert.match(smartArtBody.bodyPr, /\bwrap="square"/, 'normal SmartArt text must keep automatic wrapping')
  assert.ok(smartArtBody.text.includes('流程说明下行'), 'explicit SmartArt line break text should be preserved')
  assert.ok(smartArtBody.paragraphs >= 2, 'explicit SmartArt newline should become multiple editable paragraphs')

  const nonNumericShapes = textShapes.filter(shape => !/^\d{1,3}$/.test(shape.text))
  for (const shape of nonNumericShapes) {
    assert.match(
      shape.bodyPr,
      /\bwrap="square"/,
      `normal body text "${shape.text.slice(0, 20)}" must not be globally nowrap`,
    )
  }

  console.log('Slide PPTX text export browser checks passed')
} finally {
  await browser.close()
}
