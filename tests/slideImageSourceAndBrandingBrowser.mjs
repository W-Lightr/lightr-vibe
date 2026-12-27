// User acceptance fixes:
// 1) Independent image-source question after template selection (mandatory, multi-select, text reply, no bypass).
// 2) No user-facing ppt-master / source path / version / commit / internal template id / license prompts,
//    while keeping internal provenance, bundled LICENSE and real image credits, and never deleting user content.
// Run against clean Vite port: node tests/slideImageSourceAndBrandingBrowser.mjs [port]
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import JSZip from 'jszip'

const port = process.argv[2] || '1420'
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const LEAK_RE = /ppt-master|skills[\\/]ppt-master|src[\\/]assets[\\/]ppt-master|55c6df11|hugohe3|consulting-decision|editorial_bleed|presentation_core|sourcePath|版式与规范来源|模板规范：/i

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.on('pageerror', err => console.error('[pageerror]', err.message))
  page.setDefaultTimeout(25000)

  await page.route('**/office', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html><body></body></html>',
  }))
  await page.goto(`http://localhost:${port}/office`)

  // 先注入 __TAURI_INTERNALS__，再动态 import 任何模块，避免 imageStudio.ts 在模块顶层缓存 isMock=true 后不走 IPC mock
  await page.evaluate(() => {
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
    window.__TAURI_INTERNALS__ = { invoke: async () => null, transformCallback: () => 1 }
  })
  await page.evaluate(async () => {
    const { engineService } = await import('/src/services/engineService.ts')
    const { lightrAgentService } = await import('/src/services/lightrAgentService.ts')
    const { acpService } = await import('/src/services/acpService.ts')

    // 测试位图（本地 canvas 生成，无网络）
    const c = document.createElement('canvas')
    c.width = 960; c.height = 720
    const ctx = c.getContext('2d')
    const grad = ctx.createLinearGradient(0, 0, 960, 720)
    grad.addColorStop(0, '#0f766e'); grad.addColorStop(1, '#5eead4')
    ctx.fillStyle = grad; ctx.fillRect(0, 0, 960, 720)
    ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(680, 220, 90, 0, Math.PI * 2); ctx.fill()
    window.__photoDataUrl = c.toDataURL('image/png')

    const clone = v => (v === null || v === undefined ? v : JSON.parse(JSON.stringify(v)))
    const servers = new Map()
    const getServer = id => {
      if (!servers.has(id)) servers.set(id, { deckId: id, slides: [], activeSlideId: '', revision: 0, updatedAt: Date.now(), design: null })
      return servers.get(id)
    }
    const snap = d => ({ deckId: d.deckId, slides: clone(d.slides), activeSlideId: d.activeSlideId, revision: d.revision, updatedAt: d.updatedAt, design: clone(d.design) })
    const bump = d => { d.revision += 1; d.updatedAt = Math.max(Date.now(), d.updatedAt + 1) }

    const state = {
      servers,
      external: { image_search: 0, image_fetch: 0, image_generate: 0 },
      applyPagesCalls: 0,
      genJobIds: [],
      studioJobs: [],
      studioConfigured: false,
      createReplies: [],
      additionalReplies: [],
      acpPrompts: [],
    }
    window.__t = state
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
        if (cmd === 'plugin:event|listen') return 1
        if (cmd === 'plugin:event|unlisten') return null
        if (cmd === 'plugin:dialog|save') return 'mock-branding.pptx'
        if (cmd === 'fs_write_binary') { window.__savedPptx = args.bytes; return null }
        if (cmd === 'plugin:path|resolve_directory') return 'C:/mock-home'
        if (cmd.startsWith('plugin:')) return null

        if (cmd === 'image_settings_get') return { agentToolsEnabled: state.studioConfigured }
        if (cmd === 'image_channels') {
          return state.studioConfigured
            ? [{ id: 'ch-local', enabled: true, isDefault: true, model: 'local-img-model', models: ['local-img-model'], baseUrl: 'http://localhost:8799/v1', hasKey: true }]
            : []
        }
        if (cmd === 'image_history') return clone(state.studioJobs)
        if (cmd === 'image_generate') {
          state.external.image_generate += 1
          const id = args.input.id
          state.genJobIds.push(id)
          const job = {
            id, channelId: args.input.channelId, model: args.input.model, status: 'succeeded',
            prompt: args.input.prompt, createdAt: Date.now(), updatedAt: Date.now(),
            images: [{ id: 'art-' + id, prompt: args.input.prompt, favorite: false, createdAt: Date.now() }],
          }
          state.studioJobs.push(job)
          return clone(job)
        }
        if (cmd === 'image_read') return window.__photoDataUrl
        if (cmd === 'image_search') {
          state.external.image_search += 1
          return [{ id: 'hit-1', provider: 'openverse', thumbUrl: 'https://images.example/a.jpg', url: 'https://images.example/a.jpg', width: 1200, height: 900, title: 'photo', author: 'WebAuthor', source: 'Openverse', license: 'CC BY' }]
        }
        if (cmd === 'image_fetch') {
          state.external.image_fetch += 1
          return { dataUrl: window.__photoDataUrl, mime: 'image/png', bytes: 1024, cached: false }
        }

        if (cmd === 'slide_deck_register' || (cmd === 'slide_deck_update' && !args.expectedSlides)) {
          const d = getServer(args.deckId)
          if (JSON.stringify(d.slides) !== JSON.stringify(args.slides)) {
            d.slides = clone(args.slides); bump(d)
          }
          d.activeSlideId = args.activeSlideId
          return snap(d)
        }
        if (cmd === 'slide_deck_update' && args.expectedSlides) {
          const d = getServer(args.deckId)
          if (JSON.stringify(d.slides) !== JSON.stringify(args.expectedSlides)) throw new Error('conflict:update')
          d.slides = clone(args.slides); d.activeSlideId = args.activeSlideId; bump(d)
          return snap(d)
        }
        if (cmd === 'slide_deck_apply_pages') {
          state.applyPagesCalls += 1
          const d = getServer(args.deckId)
          const req = clone(args.request)
          const cur = clone(d.slides)
          const p = clone(req.pages[0])
          if (req.mode === 'replace_placeholder') {
            d.slides = [p]
          } else if (req.mode === 'replace') {
            const i = cur.findIndex(x => x.id === req.targetSlideId)
            if (i >= 0) d.slides[i] = p
          } else {
            let pos = cur.length
            if (typeof req.beforeSlideId === 'string') pos = cur.findIndex(x => x.id === req.beforeSlideId) + 1
            else if (req.beforeSlideId === null) pos = 0
            d.slides.splice(pos, 0, p)
          }
          if (req.design) d.design = clone(req.design)
          d.activeSlideId = p.id
          bump(d)
          return { state: snap(d), applied: true, operationId: req.operationId, revision: d.revision, affectedSlideIds: [p.id] }
        }
        if (cmd === 'slide_deck_get') {
          const d = servers.get(args.deckId)
          return d ? snap(d) : null
        }
        if (cmd === 'slide_deck_undo') {
          const d = getServer(args.deckId)
          bump(d)
          return snap(d)
        }
        if (cmd === 'slide_design_pending') return []
        if (cmd === 'slide_deck_save_design' || cmd === 'slide_deck_activate' || cmd === 'slide_design_ack' || cmd === 'slide_design_complete') return null
        return null
    }

    const { default: Editor } = await import('/src/views/office/components/SlideEditor.vue')
    const { default: CreationCard } = await import('/src/views/office/components/SlideCreationCard.vue')
    const { useSlideCreation } = await import('/src/views/office/components/useSlideCreation.ts')
    const depUrl = name => performance.getEntriesByType('resource').find(r => r.name.includes('/deps/' + name + '.js')).name
    const { createApp, h, ref } = await import(depUrl('vue'))
    const { createPinia } = await import(depUrl('pinia'))
    const { NMessageProvider } = await import(depUrl('naive-ui'))

    Object.assign(acpService, {
      connect: async () => ({ status: 'ready' }),
      status: async () => ({ status: 'ready' }),
      disconnect: async () => undefined,
      sessionNew: async () => ({ sessionId: 'acp-' + Math.random().toString(36).slice(2, 8) }),
      sessionLoad: async (_c, sessionId) => ({ sessionId }),
      prompt: async (_c, _s, text) => { state.acpPrompts.push(String(text)); return { stopReason: 'end_turn' } },
    })
    engineService.list = async () => [{ agentType: 'lightr_agent', name: 'Lightr', enabled: true, available: true }]
    engineService.defaultGet = async () => 'lightr_agent'
    localStorage.setItem('lightr.workspace.office.defaultAgent', 'lightr_agent')

    lightrAgentService.complete = async ({ system, images, allowImages }) => {
      if (allowImages || (images && images.length)) return { text: '{"issues":[]}', model: 'mock', provider: 'mock' }
      if (system.includes('只规划“新增”页面') || system.includes('只规划“新增插入”的页面')) {
        if (state.additionalReplies.length) return { text: JSON.stringify({ topic: '延续', pages: state.additionalReplies.shift() }) }
        return { text: JSON.stringify({ topic: '延续', pages: [{ kind: 'content', title: '默认新增观点页', points: ['新增论据一', '新增论据二', '新增论据三'] }] }) }
      }
      if (system.includes('输出对应数量与顺序的完整 SlideSpec')) return { text: JSON.stringify({ pages: [] }) }
      if (system.includes('输出一张完整页面的受约束 SVG')) return { text: 'non-svg-fallback' }
      if (system.includes('图片检索关键词')) return { text: 'green energy factory' }
      if (state.createReplies.length) return { text: JSON.stringify(state.createReplies.shift()) }
      return { text: JSON.stringify({
        topic: '默认主题',
        pages: [
          { kind: 'cover', title: '默认封面标题', subtitle: '副标题说明' },
          { kind: 'content', title: '默认内容页标题', points: ['核心观点一', '核心观点二', '核心观点三'] },
        ],
      }) }
    }

    const mounted = new Map()
    window.__mountEditor = (docId, key) => {
      const host = document.createElement('div')
      host.setAttribute('data-test-host', key)
      host.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;width:100vw;height:100vh;z-index:20;background:white;overflow:hidden;'
      document.body.style.margin = '0'
      document.body.appendChild(host)
      const app = createApp({ render: () => h(NMessageProvider, null, { default: () => h(Editor, { active: true, docId, title: '演示-' + docId }) }) })
      app.use(createPinia())
      app.mount(host)
      mounted.set(key, { app, host })
    }
    window.__unmountEditor = (key) => {
      const m = mounted.get(key)
      if (!m) return
      m.app.unmount(); m.host.remove(); mounted.delete(key)
    }

    // 可注入 commit 错误的控制器+卡片 harness（用于错误回退文案清洗测试）
    window.__mountErrorHarness = () => {
      const host = document.createElement('div')
      host.setAttribute('data-test-host', 'err-host')
      host.style.cssText = 'position:fixed;inset:0;background:white;z-index:30;padding:12px;overflow:auto;'
      document.body.appendChild(host)
      const messages = ref([])
      let api
      const slides = [{
        id: 'init-slide', title: '幻灯片 1', background: '#ffffff', notes: '',
        elements: [{ id: 't0', x: 60, y: 60, width: 600, text: '点击编辑标题', fontSize: 42 }],
      }]
      const app = createApp({
        setup() {
          api = useSlideCreation('office-slide-err-doc', messages, async () => {
            throw new Error('vendored ppt-master 资源缺失：skills/ppt-master/templates/layouts/editorial_bleed/templates/01_hero_full.svg (editorial_bleed:hero_full) commit 55c6df11')
          }, { getSlides: () => slides, isEditorActive: () => true })
          window.__errApi = api
          return () => h(NMessageProvider, null, { default: () => h(CreationCard, {
            spec: api.state.spec, stage: api.state.stage, busy: api.busy.value, progress: api.state.progress,
            note: api.state.note, samples: api.samples.value, error: api.error.value, media: api.state.media,
            onAction: (name, theme) => { void api.action(name, theme) },
            onMedia: m => api.setMedia(m),
          }) })
        },
      })
      app.use(createPinia())
      app.mount(host)
      mounted.set('err-host', { app, host })
    }
  })

  const host = key => page.locator(`[data-test-host="${key}"]`)
  const chatInput = key => host(key).locator('textarea[placeholder*="演示内容"], textarea[placeholder*="图片来源"]')
  const sendChat = async (key, text) => {
    await chatInput(key).fill(text)
    await chatInput(key).press('Enter')
  }
  const waitStage = (key, stage, timeout = 25000) => host(key).locator(`[data-slide-stage="${stage}"]`).waitFor({ timeout })
  const draftOf = (docId) => page.evaluate(id => JSON.parse(localStorage.getItem('lightr.office.slideDraft.v2.' + id) || 'null'), docId)
  const creationOf = (docId) => page.evaluate(id => JSON.parse(localStorage.getItem('office:slide-creation:v1:office-slide-' + id) || 'null'), docId)
  const assertNoVisibleLeak = async (key, label) => {
    const leaks = await host(key).evaluate(root => {
      const re = /ppt-master|skills[\\/]ppt-master|src[\\/]assets[\\/]ppt-master|55c6df11|hugohe3|consulting-decision|editorial_bleed|presentation_core|sourcePath|版式与规范来源|模板规范：/i
      const texts = []
      for (const card of root.querySelectorAll('[data-slide-stage]')) {
        if (re.test(card.innerText || '')) texts.push((card.innerText || '').slice(0, 120))
      }
      const titles = Array.from(root.querySelectorAll('[title]')).map(e => e.getAttribute('title') || '').filter(t => re.test(t))
      const attrs = root.querySelectorAll('[data-layout-ref], [data-template-sha256]').length
      return { texts, titles, attrs }
    })
    assert.deepEqual(leaks, { texts: [], titles: [], attrs: 0 }, `leak at ${label}: ` + JSON.stringify(leaks))
  }

  // =====================================================================
  // Scenario 1: 文字选模板与文字“直接生成”均进独立询问步骤，确认前零样页/零写入/零图片调用
  // =====================================================================
  const outlineS1 = {
    topic: '城市更新计划',
    pages: [
      { kind: 'cover', title: '城市更新行动计划', subtitle: '公共空间焕新与社区共治' },
      { kind: 'content', title: '街角口袋公园改造路径', points: ['盘活闲置边角地块', '引入居民共建花园'], imageQuery: 'urban pocket park' },
    ],
  }
  await page.evaluate(o => window.__t.createReplies.push(o), outlineS1)
  await page.evaluate(() => window.__mountEditor('text-tpl', 's1-host'))
  await page.waitForTimeout(350)
  await sendChat('s1-host', '帮我制作一份城市更新计划演示')
  await waitStage('s1-host', 'outline')
  await host('s1-host').getByRole('button', { name: '确认大纲', exact: true }).click()
  await waitStage('s1-host', 'template')

  // 推荐回复不含 ppt-master / styleId
  await sendChat('s1-host', '你推荐哪个？')
  await page.waitForTimeout(250)
  const recMsg = await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('office:slide-creation:v1:office-slide-text-tpl'))
    return s.transcript.filter(m => m.role === 'assistant').at(-1).content
  })
  assert.ok(recMsg.includes('建议选') && !LEAK_RE.test(recMsg), 'recommendation text clean of engine/styleId: ' + recMsg)
  assert.equal(await host('s1-host').locator('[data-slide-stage="template"]').isVisible(), true)

  // 模板阶段文字“直接生成”：选默认模板但仍进入 imagesource 而不是直接生成
  await sendChat('s1-host', '直接生成')
  await waitStage('s1-host', 'imagesource')
  assert.equal((await creationOf('text-tpl')).mediaConfirmed, false)
  assert.equal(await host('s1-host').locator('[data-image-source-question]').innerText(), '这份 PPT 的图片从哪里来？')
  const s1Before = await page.evaluate(() => ({
    external: { ...window.__t.external },
    applyCalls: window.__t.applyPagesCalls,
    slides: JSON.stringify(window.__t.servers.get('office-slide-text-tpl')?.slides || []),
    draft: localStorage.getItem('lightr.office.slideDraft.v2.text-tpl'),
  }))

  for (const attempt of ['开始生成', '确认继续', '跳过']) {
    await sendChat('s1-host', attempt)
    await page.waitForTimeout(250)
    assert.equal(await host('s1-host').locator('[data-slide-stage="imagesource"]').isVisible(), true, `${attempt} must stay in imagesource`)
  }
  const s1AfterAttempts = await page.evaluate(() => ({
    external: { ...window.__t.external },
    applyCalls: window.__t.applyPagesCalls,
    slides: JSON.stringify(window.__t.servers.get('office-slide-text-tpl')?.slides || []),
    draft: localStorage.getItem('lightr.office.slideDraft.v2.text-tpl'),
    samplesLen: window.__t.samplesProbe,
    stage: JSON.parse(localStorage.getItem('office:slide-creation:v1:office-slide-text-tpl')).stage,
  }))
  assert.equal(s1AfterAttempts.stage, 'imagesource')
  assert.deepEqual(s1AfterAttempts.external, s1Before.external, 'zero image_search/image_fetch/image_generate calls before source confirm')
  assert.equal(s1AfterAttempts.applyCalls, s1Before.applyCalls, 'zero apply_pages writes before source confirm')
  assert.equal(s1AfterAttempts.slides, s1Before.slides, 'canvas slides unchanged before source confirm')
  assert.equal(s1AfterAttempts.draft, s1Before.draft, 'slide draft unchanged before source confirm')
  await assertNoVisibleLeak('s1-host', 'imagesource-step')

  // 单独验证“文字序号选模板”也必须进入 imagesource
  await page.evaluate(o => window.__t.createReplies.push(o), outlineS1)
  await page.evaluate(() => window.__mountEditor('ordinal-tpl', 'ord-host'))
  await page.waitForTimeout(300)
  await sendChat('ord-host', '帮我制作一份城市更新计划演示')
  await waitStage('ord-host', 'outline')
  await host('ord-host').getByRole('button', { name: '确认大纲', exact: true }).click()
  await waitStage('ord-host', 'template')
  await sendChat('ord-host', '选第二个')
  await waitStage('ord-host', 'imagesource')
  assert.equal((await creationOf('ordinal-tpl')).mediaConfirmed, false)
  assert.equal((await page.evaluate(() => window.__t.external.image_search)), s1AfterAttempts.external.image_search, 'text template ordinal made zero image searches')
  await page.evaluate(() => window.__unmountEditor('ord-host'))
  console.log('Scenario 1 (text template & text direct-generate cannot bypass imagesource; zero side effects before confirm) passed')

  // =====================================================================
  // Scenario 1b: 最不利条件（图库与 AI 生图均已配置可用）下，问题/犹豫/纯否定文字绝不误开来源；混合否定只取肯定项
  // =====================================================================
  await page.evaluate(() => {
    window.__t.studioConfigured = true
    window.__t.studioJobs.push({ id: 'sc1b-gallery-job', prompt: 'factory solar roof', status: 'succeeded', model: 'm', images: [{ id: 'sc1b-art', prompt: 'factory solar roof', favorite: false, createdAt: Date.now() }] })
  })
  await page.evaluate(o => window.__t.createReplies.push(o), outlineS1)
  await page.evaluate(() => window.__mountEditor('neg-guard', 'neg-host'))
  await page.waitForTimeout(300)
  await sendChat('neg-host', '帮我制作一份图片来源防误判测试演示')
  await waitStage('neg-host', 'outline')
  await host('neg-host').getByRole('button', { name: '确认大纲', exact: true }).click()
  await waitStage('neg-host', 'template')
  await host('neg-host').locator('[data-slide-stage="template"] .grid button').first().click()
  await waitStage('neg-host', 'imagesource')

  // 确认图库与 AI 生图确实可用（勾选框可用但均未勾选）
  await page.waitForFunction(() => {
    const root = document.querySelector('[data-test-host="neg-host"]')
    const g = root?.querySelector('[data-source-option="generate"] input[type="checkbox"]')
    const gal = root?.querySelector('[data-source-option="gallery"] input[type="checkbox"]')
    return Boolean(g && !g.disabled && gal && !gal.disabled)
  })

  const stayPhrases = [
    'AI 生图收费吗？',
    '不用付费生图',
    '不要使用 AI 生图',
    '不要用图库',
    '不想联网',
    '我犹豫要不要用 AI 生图',
  ]
  const extBeforeStay = await page.evaluate(() => ({ ...window.__t.external }))
  const applyBeforeStay = await page.evaluate(() => window.__t.applyPagesCalls)
  for (const phrase of stayPhrases) {
    await sendChat('neg-host', phrase)
    await page.waitForTimeout(250)
    assert.equal(await host('neg-host').locator('[data-slide-stage="imagesource"]').isVisible(), true, `must stay in imagesource for: ${phrase}`)
    const c = await creationOf('neg-guard')
    assert.equal(c.mediaConfirmed, false, `mediaConfirmed must stay false for: ${phrase}`)
    assert.notEqual(c.media.generate, true, `generate must NOT be enabled by: ${phrase}`)
    assert.notEqual(c.media.gallery, true, `gallery must NOT be enabled by: ${phrase}`)
    assert.notEqual(c.media.web, true, `web must NOT be enabled by: ${phrase}`)
  }
  assert.deepEqual(await page.evaluate(() => window.__t.external), extBeforeStay, 'zero image service calls across all question/pure-negative replies')
  assert.equal(await page.evaluate(() => window.__t.applyPagesCalls), applyBeforeStay, 'zero slide writes across question/pure-negative replies')

  // 混合否定+肯定 1：“不要使用 AI 生图，只用 SVG” → 只开 SVG，AI 生图绝不被关键词二次开启
  await sendChat('neg-host', '不要使用 AI 生图，只用 SVG')
  await waitStage('neg-host', 'preview')
  const mix1 = (await creationOf('neg-guard')).media
  assert.equal(mix1.svg, true)
  assert.equal(mix1.generate, false)
  assert.equal(mix1.web, false)
  assert.equal(mix1.gallery, false)
  assert.equal(await host('neg-host').locator('[data-slide-stage="preview"]').getByRole('checkbox', { name: 'AI 生图' }).isChecked(), false, 'preview AI 生图 remains unchecked')

  // 返回重选模板回到 imagesource 再测混合 2：“不想联网，用我的图库” → 只开我的图库，不开联网和生图
  await host('neg-host').getByRole('button', { name: '更换模板', exact: true }).click()
  await waitStage('neg-host', 'template')
  await host('neg-host').locator('[data-slide-stage="template"] .grid button').nth(1).click()
  await waitStage('neg-host', 'imagesource')
  await sendChat('neg-host', '不想联网，用我的图库')
  await waitStage('neg-host', 'preview')
  const mix2 = (await creationOf('neg-guard')).media
  assert.equal(mix2.gallery, true)
  assert.equal(mix2.web, false)
  assert.equal(mix2.generate, false)
  assert.equal(mix2.svg, false)
  assert.equal(await host('neg-host').locator('[data-slide-stage="preview"]').getByRole('checkbox', { name: '联网配图' }).isChecked(), false, 'preview 联网配图 remains unchecked')
  assert.deepEqual(await page.evaluate(() => window.__t.external), extBeforeStay, 'mixed selections also called zero image services during confirmation')

  // 清理本场景，避免影响后续图库/生图可用性断言
  await page.evaluate(() => {
    window.__unmountEditor('neg-host')
    window.__t.studioConfigured = false
    window.__t.studioJobs = window.__t.studioJobs.filter(j => j.id !== 'sc1b-gallery-job')
  })
  console.log('Scenario 1b (configured gallery & AI generate worst-case: question/negation never enable, mixed only positives taken) passed')

  // =====================================================================
  // Scenario 2: 卡片“不配图”与多选互斥；确认后纯文字/原生版式生成、零外部图片服务
  // =====================================================================
  await host('s1-host').locator('[data-source-option="web"] input[type="checkbox"]').check()
  await host('s1-host').locator('[data-source-option="none"] input[type="checkbox"]').check()
  assert.equal(await host('s1-host').locator('[data-source-option="web"] input[type="checkbox"]').isChecked(), false, '不配图 unchecks web')
  assert.equal(await host('s1-host').locator('[data-source-option="none"] input[type="checkbox"]').isChecked(), true)
  await host('s1-host').locator('[data-image-source-confirm]').click()
  await waitStage('s1-host', 'preview')
  assert.equal((await creationOf('text-tpl')).media.noImage, true)
  assert.equal(await host('s1-host').getByRole('checkbox', { name: '联网配图' }).isChecked(), false)
  assert.equal(await host('s1-host').getByRole('checkbox', { name: 'SVG 插画' }).isChecked(), false)
  const beforeS2Gen = await page.evaluate(() => ({ ...window.__t.external }))
  await host('s1-host').getByRole('button', { name: /开始生成/ }).click()
  await waitStage('s1-host', 'done')
  await assertNoVisibleLeak('s1-host', 'done-no-image')
  const s2Draft = await draftOf('text-tpl')
  assert.ok(s2Draft.slides.every(s => (s.images?.length ?? 0) === 0), 'explicit 不配图 produced zero images on every page')
  assert.deepEqual(await page.evaluate(() => window.__t.external), beforeS2Gen, 'explicit 不配图 made zero external image calls during generation')
  console.log('Scenario 2 (card 不配图 multi-select exclusion and zero-image generation) passed')

  // =====================================================================
  // Scenario 3: 已配置 AI 生图可勾选但不预勾；预算保护（同批任务 ID 唯一、跨批不静默沿用付费授权、缺失先问）
  // =====================================================================
  await page.evaluate(() => { window.__t.studioConfigured = true })
  const outlineAi = {
    topic: '智能工厂视觉稿',
    pages: [
      { kind: 'cover', title: '智能工厂视觉方案', subtitle: 'AI 配图测试封面', imageQuery: 'smart factory robot' },
      { kind: 'content', title: '产线自动化视觉实景', points: ['机械臂协同装配', '视觉质检闭环'], imageQuery: 'factory robot arm' },
    ],
  }
  await page.evaluate(o => window.__t.createReplies.push(o), outlineAi)
  await page.evaluate(() => window.__mountEditor('ai-gen', 'ai-host'))
  await page.waitForTimeout(300)
  await sendChat('ai-host', '帮我制作一份智能工厂视觉方案演示')
  await waitStage('ai-host', 'outline')
  await host('ai-host').getByRole('button', { name: '确认大纲', exact: true }).click()
  await waitStage('ai-host', 'template')
  await host('ai-host').locator('[data-slide-stage="template"] .grid button').first().click()
  await waitStage('ai-host', 'imagesource')

  // 已配置渠道后 AI 生图可用但默认不勾选
  await page.waitForFunction(() => {
    const root = document.querySelector('[data-test-host="ai-host"]')
    const cb = root?.querySelector('[data-source-option="generate"] input[type="checkbox"]')
    return Boolean(cb && !cb.disabled)
  })
  assert.equal(await host('ai-host').locator('[data-source-option="generate"] input[type="checkbox"]').isChecked(), false, 'AI 生图 never pre-checked even when configured')

  // 文字请求未配置之外的图库（当前无作品）→ 不启用图库、留在本步骤；请求多选“AI 生图 + 我的图库”不可用时拒绝图库
  const genBeforeConfirm = await page.evaluate(() => ({ ...window.__t.external }))
  await sendChat('ai-host', 'AI 生图 + 我的图库')
  await page.waitForTimeout(350)
  assert.equal(await host('ai-host').locator('[data-slide-stage="imagesource"]').isVisible(), true, 'unavailable gallery in text combo rejected and stays in imagesource')
  assert.deepEqual(await page.evaluate(() => window.__t.external), genBeforeConfirm, 'no image calls from rejected combo')

  // 通过卡片勾选 SVG + AI 生图并确认
  await host('ai-host').locator('[data-source-option="svg"] input[type="checkbox"]').check()
  await host('ai-host').locator('[data-source-option="generate"] input[type="checkbox"]').check()
  await host('ai-host').locator('[data-image-source-confirm]').click()
  await waitStage('ai-host', 'preview')
  const aiMediaConfirmed = (await creationOf('ai-gen')).media
  assert.equal(aiMediaConfirmed.generate, true)
  assert.equal(aiMediaConfirmed.svg, true)
  assert.deepEqual(await page.evaluate(() => window.__t.external), genBeforeConfirm, 'confirming AI generation choice itself made zero image_generate calls')

  await host('ai-host').getByRole('button', { name: /开始生成/ }).click()
  await waitStage('ai-host', 'done', 35000)
  assert.ok((await page.evaluate(() => window.__t.external.image_generate)) > 0, 'explicitly selected AI generation ran after generation start')
  const jobIdsAfterCreate = await page.evaluate(() => window.__t.genJobIds.slice())
  assert.ok(jobIdsAfterCreate.every(id => id.startsWith('ppt-')), 'budget/dedupe job IDs use ppt-<run>-<idx> prefix: ' + jobIdsAfterCreate.join(','))
  assert.equal(new Set(jobIdsAfterCreate).size, jobIdsAfterCreate.length, 'no duplicate paid job IDs submitted within batch')

  // 跨批续写：付费生图不静默继承到新批新页，需重新确认（回到独立图片来源询问且 generate 复位为 false）
  await page.evaluate(() => window.__t.additionalReplies.push([{ kind: 'content', title: '续写下一期智能工厂', points: ['产能弹性扩展', '能耗智能优化'] }]))
  await sendChat('ai-host', '继续生成 1 页')
  await waitStage('ai-host', 'outline')
  await host('ai-host').getByRole('button', { name: '确认大纲', exact: true }).click()
  await waitStage('ai-host', 'imagesource')
  const aiContCreation = await creationOf('ai-gen')
  assert.equal(aiContCreation.media.generate, false, 'paid generate flag reset to false on new batch to protect budget')
  assert.equal(aiContCreation.mediaConfirmed, false, 'paid batch requires fresh source confirmation')

  // 本批改为纯文字回复“不配图”→ 生成续写页，绝不再发起任何生图调用
  const genCallsBeforeCont = await page.evaluate(() => window.__t.external.image_generate)
  await sendChat('ai-host', '不配图')
  await waitStage('ai-host', 'preview')
  await host('ai-host').getByRole('button', { name: /开始生成/ }).click()
  await waitStage('ai-host', 'done', 30000)
  assert.equal(await page.evaluate(() => window.__t.external.image_generate), genCallsBeforeCont, 'continuation made ZERO paid generation calls without fresh opt-in')
  await page.evaluate(() => window.__unmountEditor('ai-host'))
  await page.evaluate(() => { window.__t.studioConfigured = false })

  // 图库可用时可多选“我的图库 + SVG”（勾选真实可选图库，生成时图库本地检索优先/回退）
  await page.evaluate(() => {
    window.__t.studioJobs.push({ id: 'gallery-job-1', prompt: 'factory solar roof workshop', status: 'succeeded', model: 'm', images: [{ id: 'g-art-1', prompt: 'factory solar roof', favorite: false, createdAt: Date.now() }] })
  })
  await page.evaluate(o => window.__t.createReplies.push(o), outlineS1)
  await page.evaluate(() => window.__mountEditor('gal-doc', 'gal-host'))
  await page.waitForTimeout(300)
  await sendChat('gal-host', '帮我制作一份图库来源测试演示')
  await waitStage('gal-host', 'outline')
  await host('gal-host').getByRole('button', { name: '确认大纲', exact: true }).click()
  await waitStage('gal-host', 'template')
  await host('gal-host').locator('[data-slide-stage="template"] .grid button').first().click()
  await waitStage('gal-host', 'imagesource')
  await page.waitForFunction(() => {
    const root = document.querySelector('[data-test-host="gal-host"]')
    const cb = root?.querySelector('[data-source-option="gallery"] input[type="checkbox"]')
    return Boolean(cb && !cb.disabled)
  })
  await host('gal-host').locator('[data-source-option="gallery"] input[type="checkbox"]').check()
  await host('gal-host').locator('[data-source-option="svg"] input[type="checkbox"]').check()
  await host('gal-host').locator('[data-image-source-confirm]').click()
  await waitStage('gal-host', 'preview')
  const galMedia = (await creationOf('gal-doc')).media
  assert.equal(galMedia.gallery && galMedia.svg, true, 'multi-select gallery + SVG both preserved after confirmation')
  await page.evaluate(() => window.__unmountEditor('gal-host'))
  console.log('Scenario 3 (configured/unconfigured AI generate gating, budget job-id protection, cross-batch non-inheritance, gallery+SVG multi-select) passed')

  // =====================================================================
  // Scenario 4: 已明确选择的非付费来源续写可沿用；缺失选择先问（含 legacy preview 草稿恢复）
  // =====================================================================
  // text-tpl 已明确选择过“不配图”（mediaConfirmed=true）→ 续写确认大纲后直接复用进入 preview
  await page.evaluate(() => window.__t.additionalReplies.push([{ kind: 'content', title: '续写公园运营维护', points: ['日常养护责任到人', '季度居民满意度回访'] }]))
  await sendChat('s1-host', '继续生成 1 页')
  await waitStage('s1-host', 'outline')
  await host('s1-host').getByRole('button', { name: '确认大纲', exact: true }).click()
  await waitStage('s1-host', 'preview')
  assert.equal((await creationOf('text-tpl')).media.noImage, true, 'continuation reused confirmed 不配图 choice')
  await page.evaluate(() => window.__unmountEditor('s1-host'))

  // Legacy 草稿缺 mediaConfirmed → 续写缺失选择先问（进 imagesource 而非 preview）
  await page.evaluate(() => {
    const theme = { key: 'minimal', name: '极简白', background: '#ffffff', text: '#171717', accent: '#185abd', surface: '#f3f6fb', muted: '#666666' }
    const pages = [
      { id: 'leg-1', title: '历史第一页', background: '#ffffff', notes: '', elements: [{ id: 'le1', x: 60, y: 60, width: 600, text: '历史第一页', fontSize: 28, fill: '#171717' }] },
      { id: 'leg-2', title: '历史第二页', background: '#ffffff', notes: '', elements: [{ id: 'le2', x: 60, y: 60, width: 600, text: '历史第二页', fontSize: 28, fill: '#171717' }] },
    ]
    localStorage.setItem('lightr.office.slideDraft.v2.legacy-doc', JSON.stringify({
      version: 1, slides: pages, activeSlideId: 'leg-1', updatedAt: Date.now(), theme, design: null, generation: undefined,
    }))
    localStorage.setItem('office:slide-creation:v1:office-slide-legacy-doc', JSON.stringify({
      runId: 'legacy-run-1', progress: 2, history: ['旧演示'], transcript: [], issues: [], usedMedia: {},
      media: { svg: true, gallery: false, web: false, generate: false, density: 'medium' },
      design: null, operation: null, handledRequestIds: [], reviewReport: null,
      spec: { topic: '历史演示', projectType: '', audience: '', focus: [], theme, pages: [{ kind: 'content', title: '历史第一页', points: ['旧要点'] }] },
      stage: 'done', note: '已完成',
      // 故意不设置 mediaConfirmed（模拟历史草稿缺失图片来源选择记录）
    }))
    window.__mountEditor('legacy-doc', 'leg-host')
  })
  await page.waitForTimeout(400)
  await page.evaluate(() => window.__t.additionalReplies.push([{ kind: 'content', title: '历史续写页', points: ['续写内容甲', '续写内容乙'] }]))
  const extBeforeLegacy = await page.evaluate(() => ({ ...window.__t.external }))
  const applyBeforeLegacy = await page.evaluate(() => window.__t.applyPagesCalls)
  await sendChat('leg-host', '继续生成 1 页')
  await waitStage('leg-host', 'outline')
  await host('leg-host').getByRole('button', { name: '确认大纲', exact: true }).click()
  await waitStage('leg-host', 'imagesource')
  assert.equal((await creationOf('legacy-doc')).mediaConfirmed, false)
  assert.equal(await page.evaluate(() => window.__t.applyPagesCalls), applyBeforeLegacy, 'missing-source legacy continuation wrote zero pages before confirm')
  assert.deepEqual(await page.evaluate(() => window.__t.external), extBeforeLegacy, 'missing-source legacy continuation called zero image services before confirm')
  await sendChat('leg-host', 'SVG 插画')
  await waitStage('leg-host', 'preview')
  assert.equal((await creationOf('legacy-doc')).mediaConfirmed, true)
  await page.evaluate(() => window.__unmountEditor('leg-host'))

  // Legacy preview 草稿缺 mediaConfirmed → 恢复挂载时不直接停在 preview，而是回到 imagesource
  await page.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem('office:slide-creation:v1:office-slide-legacy-doc'))
    raw.stage = 'preview'
    raw.mediaConfirmed = undefined
    localStorage.setItem('office:slide-creation:v1:office-slide-legacy-doc', JSON.stringify(raw))
    window.__mountEditor('legacy-doc', 'leg-host-2')
  })
  await page.waitForTimeout(400)
  assert.equal(await host('leg-host-2').locator('[data-slide-stage="imagesource"]').isVisible(), true, 'legacy unconfirmed preview draft restored to imagesource instead of preview')
  await page.evaluate(() => window.__unmountEditor('leg-host-2'))
  console.log('Scenario 4 (confirmed continuation reuse vs legacy missing-choice ask-first and preview restore guard) passed')

  // =====================================================================
  // Scenario 5: 悬浮/错误回退/旧生成备注/导出 PPTX 全包隐藏与用户内容、真实图片署名保留
  // =====================================================================
  // 5a: 错误回退提示（卡片 role=alert 与对话 assistant 消息）不泄漏 ppt-master / skills 路径 / 内部 layoutRef
  await page.evaluate(() => window.__mountErrorHarness())
  await page.evaluate(async () => {
    const api = window.__errApi
    // 直接构造预览确认状态以聚焦 generate 错误路径
    const theme = { key: 'minimal', name: '极简白', background: '#ffffff', text: '#171717', accent: '#185abd', surface: '#f3f6fb', muted: '#666666' }
    api.state.spec = { topic: '错误测试', projectType: '', audience: '', focus: [], theme, pages: [{ kind: 'content', title: '错误页', points: ['保留内容点甲', '保留内容点乙'] }] }
    api.state.stage = 'preview'
    api.setMedia({ svg: true, gallery: false, web: false, generate: false, density: 'medium' })
    await api.action('generate')
  })
  await waitStage('err-host', 'paused')
  const errText = await host('err-host').locator('[role="alert"]').innerText()
  const errChat = await page.evaluate(() => window.__errApi.state.transcript.filter(m => m.role === 'assistant').at(-1).content)
  assert.ok(errText.length > 0 && !LEAK_RE.test(errText), 'error alert sanitized of engine/path/layoutRef: ' + errText)
  assert.ok(!LEAK_RE.test(errChat), 'error chat message sanitized: ' + errChat)
  assert.ok(!LEAK_RE.test(await host('err-host').innerText()))
  await page.evaluate(() => window.__unmountEditor('err-host'))

  // 5b: 旧草稿中机器写入的 ppt-master 备注被隐藏；用户自己写的（含“模板来源：用户…”）备注与真实图片署名完整保留并导出
  await page.evaluate(() => {
    const photo = window.__photoDataUrl
    const notes = '模板来源：ppt-master skills/ppt-master/templates/layouts/presentation_core/templates/01_title_slide.svg @ 8.0.2 (55c6df11) · MIT\n用户自己的讲稿备注-保留我\n模板来源：用户内部资料库'
    const pages = [
      {
        id: 'ln-1', title: '保留用户内容封面', background: '#ffffff', notes,
        elements: [{ id: 'ln-t', x: 60, y: 60, width: 600, text: '保留用户内容封面', fontSize: 30, fill: '#171717' }],
        images: [{ id: 'ln-im', src: photo, x: 500, y: 160, width: 380, height: 285, credit: 'PhotoAuthor / Wikimedia · CC BY-SA 4.0', fit: 'cover' }],
      },
    ]
    localStorage.setItem('lightr.office.slideDraft.v2.legacy-notes', JSON.stringify({
      version: 1, slides: pages, activeSlideId: 'ln-1', updatedAt: Date.now(), theme: null, design: null,
    }))
    window.__mountEditor('legacy-notes', 'ln-host')
  })
  await page.waitForTimeout(450)
  const canvasNotes = await host('ln-host').locator('textarea.notes-input').inputValue()
  assert.ok(!/ppt-master|skills[\\/]ppt-master|55c6df11/i.test(canvasNotes), 'canvas notes bar hides legacy machine template banner: ' + canvasNotes)
  assert.ok(canvasNotes.includes('用户自己的讲稿备注-保留我') && canvasNotes.includes('模板来源：用户内部资料库'), 'user notes (even starting with 模板来源：) NOT deleted: ' + canvasNotes)

  await host('ln-host').getByRole('button', { name: '文件', exact: true }).click()
  await page.locator('.n-dropdown-option').filter({ hasText: '导出 PPT' }).first().click()
  try {
    await page.waitForFunction(() => (window.__savedPptx?.length || 0) > 0, null, { timeout: 15000 })
  } catch (err) {
    const toasts = await page.locator('.n-message').allInnerTexts()
    throw new Error('export failed, toasts=' + JSON.stringify(toasts) + ' | ' + String(err))
  }
  const bytes = Uint8Array.from(await page.evaluate(() => window.__savedPptx))
  const zip = await JSZip.loadAsync(bytes)
  const allXml = []
  for (const name of Object.keys(zip.files)) {
    if (/\.(xml|rels)$/i.test(name)) allXml.push([name, await zip.file(name).async('string')])
  }
  for (const [name, xml] of allXml) {
    assert.ok(!/ppt-master|skills[\\/]ppt-master|55c6df11|hugohe3|editorial_bleed|presentation_core/i.test(xml), `exported XML ${name} leaks template engine info`)
  }
  const notesXmlJoined = allXml.filter(([n]) => /notesSlide\d+\.xml$/.test(n)).map(([, x]) => x).join('\n')
  assert.ok(notesXmlJoined.includes('用户自己的讲稿备注-保留我') && notesXmlJoined.includes('模板来源：用户内部资料库'), 'exported notes keep user notes')
  assert.ok(notesXmlJoined.includes('PhotoAuthor') && notesXmlJoined.includes('CC BY-SA 4.0'), 'exported notes keep real image attribution/license of the photo itself')
  assert.ok(allXml.some(([n, x]) => /slides\/slide\d+\.xml$/.test(n) && x.includes('<p:pic>')), 'real image shape exported natively')
  await page.evaluate(() => window.__unmountEditor('ln-host'))
  console.log('Scenario 5 (error fallback text, hover tooltips, canvas/export legacy banner strip with user content & real photo credits kept) passed')

  console.log('ALL image-source step and branding-hiding acceptance checks passed')
} finally {
  await browser.close()
}
