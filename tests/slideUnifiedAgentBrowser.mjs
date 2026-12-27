// R1–R5 unified PPT agent end-to-end browser acceptance with mocked model & IPC (no real paid/network services).
// Run after starting a clean Vite instance: node tests/slideUnifiedAgentBrowser.mjs [port]
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import JSZip from 'jszip'

const port = process.argv[2] || '1420'
const browser = await chromium.launch({ channel: 'msedge', headless: true })

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.on('pageerror', err => console.error('[pageerror]', err.message))
  page.setDefaultTimeout(20000)

  await page.route('**/office', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html><body></body></html>',
  }))
  await page.goto(`http://localhost:${port}/office`)

  await page.evaluate(async () => {
    const { engineService } = await import('/src/services/engineService.ts')
    const { lightrAgentService } = await import('/src/services/lightrAgentService.ts')
    const { acpService } = await import('/src/services/acpService.ts')
    const { dispatchUpdate } = await import('/src/services/acpEvents.ts')
    const { default: Editor } = await import('/src/views/office/components/SlideEditor.vue')
    const depUrl = name => performance.getEntriesByType('resource').find(r => r.name.includes('/deps/' + name + '.js')).name
    const { createApp, h } = await import(depUrl('vue'))
    const { createPinia } = await import(depUrl('pinia'))
    const { NMessageProvider } = await import(depUrl('naive-ui'))

    // ---------- 测试用位图素材（本地 canvas 生成，不请求网络） ----------
    const c = document.createElement('canvas')
    c.width = 960
    c.height = 720
    const ctx = c.getContext('2d')
    const grad = ctx.createLinearGradient(0, 0, 960, 720)
    grad.addColorStop(0, '#1e3a8a')
    grad.addColorStop(1, '#38bdf8')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, 960, 720)
    ctx.fillStyle = '#f8fafc'
    ctx.beginPath()
    ctx.arc(620, 260, 110, 0, Math.PI * 2)
    ctx.fill()
    window.__photoDataUrl = c.toDataURL('image/png')

    // ---------- 有状态 IPC 模拟器：对齐 Rust 原子提交/revision/operationId 幂等/邻点/撤销契约 ----------
    const clone = v => (v === null || v === undefined ? v : JSON.parse(JSON.stringify(v)))
    const servers = new Map()
    const getServer = (deckId) => {
      if (!servers.has(deckId)) {
        servers.set(deckId, { deckId, slides: [], activeSlideId: '', revision: 0, updatedAt: 0, design: null, history: [], appliedOps: new Map() })
      }
      return servers.get(deckId)
    }
    const snap = d => ({ deckId: d.deckId, slides: clone(d.slides), activeSlideId: d.activeSlideId, revision: d.revision, updatedAt: d.updatedAt, design: clone(d.design) })
    const bump = (d) => { d.revision += 1; d.updatedAt = Math.max(Date.now(), d.updatedAt + 1) }
    const own = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k)

    const mockState = {
      servers,
      externalCalls: { image_search: 0, image_fetch: 0, image_generate: 0 },
      acpPrompts: [],
      commits: [],
      ackedIds: [],
      completedOpIds: [],
      pendingFromRust: [],
      dropOnceForTitle: null,
      injectManualOnReplaceFor: null,
      agentSvgMode: 'off',
      additionalReplies: [],
      createReplies: [],
      visionReviewCalls: [],
      visionReviewReply: { issues: [] },
    }
    window.__mock = mockState
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }

    window.__TAURI_INTERNALS__ = {
      invoke: async (command, args) => {
        if (command === 'plugin:dialog|save') return 'mock-unified.pptx'
        if (command === 'fs_write_binary') { window.__savedPptx = args.bytes; return null }
        if (command === 'plugin:event|listen') return 1
        if (command === 'plugin:event|unlisten') return null
        if (command === 'plugin:path|resolve_directory') return 'C:/mock-home'
        if (command.startsWith('plugin:')) return null

        if (command === 'image_search') {
          mockState.externalCalls.image_search += 1
          const seq = (window.__imgSeq = (window.__imgSeq || 0) + 1)
          const url = `https://images.example/photo-${seq}.jpg`
          return [{
            id: 'img-' + seq, provider: 'openverse', thumbUrl: url, url, width: 1200, height: 900,
            title: 'Factory solar panels ' + seq, author: 'MockPhoto', source: 'Openverse', license: 'CC BY',
          }]
        }
        if (command === 'image_fetch') {
          mockState.externalCalls.image_fetch += 1
          return { dataUrl: window.__photoDataUrl, mime: 'image/png', bytes: 1024, cached: false }
        }
        if (command === 'image_generate') {
          mockState.externalCalls.image_generate += 1
          return { id: args?.input?.id || 'job', status: 'failed', images: [] }
        }
        if (command === 'image_settings_get') return { agentToolsEnabled: false }
        if (command === 'image_channels' || command === 'image_history') return []
        if (command === 'image_read') return window.__photoDataUrl

        if (command === 'slide_deck_active') {
          return { deckId: 'office-slide-active-placeholder', slides: [], activeSlideId: '', revision: 1 }
        }
        if (command === 'slide_deck_register' || (command === 'slide_deck_update' && !args.expectedSlides)) {
          const d = getServer(args.deckId)
          if (JSON.stringify(d.slides) !== JSON.stringify(args.slides)) {
            d.slides = clone(args.slides)
            bump(d)
          }
          d.activeSlideId = args.activeSlideId
          return snap(d)
        }
        if (command === 'slide_deck_update' && args.expectedSlides) {
          const d = getServer(args.deckId)
          if (JSON.stringify(d.slides) !== JSON.stringify(args.expectedSlides)) throw new Error('画布已变更，请核对后重试')
          const pages = clone(args.slides)
          const idx = pages.findIndex(p => p.id === args.activeSlideId)
          d.history.push({ kind: 'replace', targetId: pages[idx]?.id, beforePage: clone(d.slides[idx]), afterPage: clone(pages[idx]) })
          d.slides = pages
          d.activeSlideId = args.activeSlideId
          bump(d)
          return snap(d)
        }
        if (command === 'slide_deck_apply_pages') {
          const d = getServer(args.deckId)
          const req = clone(args.request)
          const fingerprint = JSON.stringify({
            mode: req.mode, pages: req.pages, targetSlideId: req.targetSlideId,
            beforeSlideId: req.beforeSlideId, afterSlideId: req.afterSlideId,
          })
          // 幂等优先于版本与锚点校验（与 Rust slide_deck_apply_pages 契约一致）
          if (d.appliedOps.has(req.operationId)) {
            const rec = d.appliedOps.get(req.operationId)
            if (rec.fingerprint !== fingerprint) throw new Error('conflict:operation_id:操作 ID 已用于不同内容')
            return { state: snap(d), applied: false, operationId: req.operationId, revision: d.revision, affectedSlideIds: rec.affectedIds }
          }

          // 模拟生成期间用户在目标页做了手工编辑（服务端版本与内容同步变化）
          if (req.mode === 'replace' && mockState.injectManualOnReplaceFor === req.pages[0].id) {
            mockState.injectManualOnReplaceFor = null
            const ti = d.slides.findIndex(x => x.id === req.pages[0].id)
            if (ti >= 0) d.slides[ti] = { ...d.slides[ti], notes: '生成期间手工改的新备注' }
            bump(d)
          }

          if (req.expectedRevision !== undefined && req.expectedRevision !== d.revision) {
            throw new Error(`conflict:revision:expected=${req.expectedRevision},actual=${d.revision}`)
          }

          const cur = clone(d.slides)
          const p = clone(req.pages[0])
          if (req.mode === 'replace_placeholder') {
            const curIds = cur.map(x => x.id).join('|')
            const expIds = (req.expectedSlideIds || []).join('|')
            if (curIds !== expIds) throw new Error('conflict:baseline_ids')
            d.history.push({ kind: 'replace_placeholder', beforeSlides: cur, afterPages: [clone(p)] })
            d.slides = [clone(p)]
          } else if (req.mode === 'replace') {
            const i = cur.findIndex(x => x.id === req.targetSlideId)
            if (i < 0 || (req.expectedPage && JSON.stringify(cur[i]) !== JSON.stringify(req.expectedPage))) {
              throw new Error('conflict:target_modified')
            }
            d.history.push({ kind: 'replace', targetId: req.targetSlideId, beforePage: cur[i], afterPage: clone(p) })
            d.slides[i] = clone(p)
          } else {
            for (const np of req.pages) {
              if (d.slides.some(x => x.id === np.id)) throw new Error('conflict:duplicate_id:' + np.id)
            }
            let pos = cur.length
            if (own(req, 'beforeSlideId')) {
              if (req.beforeSlideId === null) {
                pos = 0
              } else {
                const bi = cur.findIndex(x => x.id === req.beforeSlideId)
                if (bi < 0) throw new Error('conflict:anchor')
                pos = bi + 1
                if (own(req, 'afterSlideId')) {
                  if (req.afterSlideId === null && pos !== cur.length) throw new Error('conflict:anchor:end')
                  if (typeof req.afterSlideId === 'string' && cur[pos]?.id !== req.afterSlideId) throw new Error('conflict:anchor:not-adjacent')
                }
              }
            }
            d.history.push({ kind: 'insert', ids: req.pages.map(x => x.id), afterPages: clone(req.pages) })
            d.slides.splice(pos, 0, ...clone(req.pages))
          }
          if (req.design) d.design = clone(req.design)
          bump(d)
          const affectedIds = req.mode === 'replace' ? [req.targetSlideId] : req.pages.map(x => x.id)
          d.appliedOps.set(req.operationId, { fingerprint, affectedIds })
          d.activeSlideId = req.activate === false && d.slides.some(x => x.id === d.activeSlideId) ? d.activeSlideId : p.id
          mockState.commits.push({ mode: req.mode, title: p.title, pageId: p.id, deckId: args.deckId })

          if (mockState.dropOnceForTitle === p.title) {
            mockState.dropOnceForTitle = null
            throw new Error('模拟网络中断：服务端已写入页面，但提交回执未送达客户端')
          }
          return { state: snap(d), applied: true, operationId: req.operationId, revision: d.revision, affectedSlideIds: affectedIds }
        }
        if (command === 'slide_deck_undo') {
          const d = getServer(args.deckId)
          const entry = d.history[d.history.length - 1]
          if (!entry) throw new Error('没有可撤销的 AI 修改')
          const fail = () => { throw new Error('生成页已被修改或移动，未撤销以保留手工编辑') }
          if (entry.kind === 'replace_placeholder') {
            const t = entry.afterPages[0]
            const idx = d.slides.findIndex(x => x.id === t.id)
            if (idx < 0 || JSON.stringify(d.slides[idx]) !== JSON.stringify(t)) fail()
            const next = d.slides.slice()
            next.splice(idx, 1, ...clone(entry.beforeSlides))
            d.slides = next
          } else if (entry.kind === 'replace') {
            const idx = d.slides.findIndex(x => x.id === entry.targetId)
            if (idx < 0 || JSON.stringify(d.slides[idx]) !== JSON.stringify(entry.afterPage)) fail()
            d.slides[idx] = clone(entry.beforePage)
          } else if (entry.kind === 'insert') {
            for (const ap of entry.afterPages) {
              const idx = d.slides.findIndex(x => x.id === ap.id)
              if (idx < 0 || JSON.stringify(d.slides[idx]) !== JSON.stringify(ap)) fail()
            }
            const ids = new Set(entry.ids)
            d.slides = d.slides.filter(x => !ids.has(x.id))
          }
          d.history.pop()
          bump(d)
          return snap(d)
        }
        if (command === 'slide_deck_get') {
          const d = servers.get(args.deckId)
          return d ? snap(d) : null
        }
        if (command === 'slide_deck_save_design') {
          const d = getServer(args.deckId)
          d.design = clone(args.design)
          return null
        }
        if (command === 'slide_design_pending') {
          return clone(mockState.pendingFromRust.filter(r => !args.deckId || r.deckId === args.deckId))
        }
        if (command === 'slide_design_ack') {
          mockState.ackedIds.push(...(args.requestIds || []))
          mockState.pendingFromRust = mockState.pendingFromRust.filter(r => !args.requestIds.includes(r.requestId))
          return null
        }
        if (command === 'slide_design_complete') {
          mockState.completedOpIds.push(...(args.operationIds || []))
          return null
        }
        if (command === 'slide_deck_activate') return null
        return null
      },
      transformCallback: () => 1,
    }

    // ACP mocks：精确文字修改会走到 acpService.prompt；创作路径绝不走到这里。
    Object.assign(acpService, {
      connect: async () => ({ status: 'ready' }),
      status: async () => ({ status: 'ready' }),
      disconnect: async () => undefined,
      cancel: async () => undefined,
      sessionNew: async () => ({ sessionId: 'acp-sess-' + Math.random().toString(36).slice(2, 8) }),
      sessionLoad: async (_c, sessionId) => ({ sessionId }),
      prompt: async (conn, sessionId, text) => {
        mockState.acpPrompts.push(String(text))
        dispatchUpdate({ connId: conn, sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已直接修改文字' } } })
        return { stopReason: 'end_turn' }
      },
    })

    engineService.list = async () => [{ agentType: 'lightr_agent', name: 'Lightr', enabled: true, available: true }]
    engineService.defaultGet = async () => 'lightr_agent'

    const escXml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

    // 可编程模型补全 mock：按 system 提示类型分派，绝不调用真实上游或付费服务。
    lightrAgentService.complete = async ({ system, prompt, images, allowImages }) => {
      if (allowImages === true || (Array.isArray(images) && images.length)) {
        mockState.visionReviewCalls.push({ imageCount: (images || []).length, allowImages, prompt })
        return { text: JSON.stringify(mockState.visionReviewReply), model: 'mock-vl', provider: 'mock' }
      }
      if (system.includes('图片检索关键词')) {
        return { text: 'modern factory solar energy', model: 'mock', provider: 'mock' }
      }
      if (system.includes('只规划“新增”页面') || system.includes('只规划“新增插入”的页面')) {
        const ctx = JSON.parse(prompt)
        const n = ctx.targetNewCount
        if (mockState.additionalReplies.length) {
          const queued = mockState.additionalReplies.shift()
          return { text: JSON.stringify({ topic: ctx.topic || '续写主题', pages: queued }) }
        }
        const defaults = []
        for (let i = 0; i < n; i++) {
          defaults.push({
            kind: 'content',
            title: (system.includes('续写一份') ? '续写新增观点 ' : '插页观点 ') + (window.__seq = (window.__seq || 0) + 1),
            points: ['与已有页衔接的具体论据一', '可落地的行动建议与责任人', '预期收益与验收口径'],
            imageQuery: 'modern factory solar panels',
          })
        }
        return { text: JSON.stringify({ topic: '延续主题', pages: defaults }) }
      }
      if (system.includes('输出对应数量与顺序的完整 SlideSpec')) {
        const ctx = JSON.parse(prompt)
        return { text: JSON.stringify({ pages: ctx.pages.map(p => ({ ...p.current })) }) }
      }
      if (system.includes('输出一张完整页面的受约束 SVG')) {
        const mode = mockState.agentSvgMode
        if (mode === 'custom') {
          const ctx = JSON.parse(prompt)
          const title = escXml(ctx.item.title)
          const point = escXml(ctx.item.points?.[0] || ctx.item.subtitle || '重点支撑说明')
          return { text: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><rect x="0" y="0" width="1280" height="720" fill="#101827"/><rect x="72" y="150" width="12" height="420" rx="6" fill="#38BDF8"/><circle cx="1060" cy="300" r="140" fill="#0EA5E9" fill-opacity="0.25"/><text x="130" y="270" font-family="Microsoft YaHei" font-size="52" font-weight="700" fill="#FFFFFF">${title}</text><text x="130" y="370" font-family="Microsoft YaHei" font-size="26" fill="#E2E8F0">${point}</text></svg>` }
        }
        if (mode === 'malicious') {
          return { text: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><script>window.__xssExecuted=1</script><rect x="0" y="0" width="100" height="100" onclick="window.__xssExecuted=2"/><image href="https://evil.test/x.png" x="0" y="0" width="100" height="100"/><text x="20" y="50">bad</text></svg>` }
        }
        if (mode === 'complex-path') {
          const ctx = JSON.parse(prompt)
          const title = escXml(ctx.item.title)
          const imgTag = ctx.item.imageSrc ? '<image href="#main" x="820" y="120" width="360" height="270"/>' : ''
          return { text: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><rect x="0" y="0" width="1280" height="720" fill="#FFFFFF"/><path d="M700 120 C900 40 1150 160 1180 320 Q1100 480 820 460 L700 400 Z" fill="#2563EB" opacity="0.85"/>${imgTag}<text x="80" y="180" font-family="Microsoft YaHei" font-size="44" font-weight="700" fill="#111827">${title}</text><text x="80" y="270" font-family="Microsoft YaHei" font-size="22" fill="#1F2937">曲线装饰局部处理，文字保持原生文本框</text></svg>` }
        }
        return { text: 'plain non-svg fallback response' }
      }
      if (system.includes('选择布局')) return { text: JSON.stringify({ layout: 'text' }) }
      if (mockState.createReplies.length) {
        const r = mockState.createReplies.shift()
        return { text: JSON.stringify(r) }
      }
      return { text: JSON.stringify({
        topic: '数字化转型',
        pages: [
          { kind: 'cover', title: '数字化转型汇报', subtitle: '管理层专题汇报' },
          { kind: 'content', title: '现状与核心瓶颈', points: ['流程数字化程度不足', '数据孤岛导致协同成本高', '客户响应周期偏长'] },
        ],
      }) }
    }

    const mounted = new Map()
    window.__mountEditor = (docId, hostKey) => {
      const host = document.createElement('div')
      host.setAttribute('data-test-host', hostKey)
      host.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;width:100vw;height:100vh;z-index:20;background:#f8fafc;overflow:hidden;'
      document.body.style.margin = '0'
      document.body.style.overflow = 'hidden'
      document.body.appendChild(host)
      const app = createApp({
        render: () => h(NMessageProvider, null, { default: () => h(Editor, { active: true, docId, title: '演示-' + docId }) }),
      })
      app.use(createPinia())
      app.mount(host)
      mounted.set(hostKey, { app, host })
      return true
    }
    window.__unmountEditor = (hostKey) => {
      const item = mounted.get(hostKey)
      if (!item) return
      item.app.unmount()
      item.host.remove()
      mounted.delete(hostKey)
    }
  })

  const host = key => page.locator(`[data-test-host="${key}"]`)
  const chatInput = key => host(key).locator('textarea[placeholder*="演示内容"], textarea[placeholder*="图片来源"]')
  const sendChat = async (key, text) => {
    const input = chatInput(key)
    await input.fill(text)
    await input.press('Enter')
  }
  const draftOf = (docId) => page.evaluate(id => JSON.parse(localStorage.getItem('lightr.office.slideDraft.v2.' + id) || 'null'), docId)
  const serverSlidesOf = (docId) => page.evaluate(id => window.__mock.servers.get('office-slide-' + id)?.slides || [], docId)
  const hostDocId = (key) => key.replace(/-host(-\d+)?$/, '-doc')
  const waitStage = async (key, stage, timeout = 20000) => {
    try {
      await host(key).locator(`[data-slide-stage="${stage}"]`).waitFor({ timeout })
    } catch (err) {
      const diag = await page.evaluate(({ docId }) => {
        const creation = JSON.parse(localStorage.getItem('office:slide-creation:v1:office-slide-' + docId) || 'null')
        return {
          visibleStages: Array.from(document.querySelectorAll('[data-slide-stage]')).map(el => el.getAttribute('data-slide-stage')),
          alerts: Array.from(document.querySelectorAll('[role="alert"]')).map(el => el.textContent),
          toasts: Array.from(document.querySelectorAll('.n-message')).map(el => el.textContent),
          creationStage: creation?.stage,
          creationNote: creation?.note,
          creationPages: creation?.spec?.pages?.length,
          op: creation?.operation ? { kind: creation.operation.kind, mode: creation.operation.mode, progress: undefined, targetPageIds: creation.operation.targetPageIds } : null,
          acpCount: window.__mock.acpPrompts.length,
        }
      }, { docId: hostDocId(key) })
      throw new Error(`waitStage(${key}, ${stage}) timeout: ` + JSON.stringify(diag) + ' | ' + String(err))
    }
  }
  const visibleLeakCheck = async (key, label) => {
    const leaks = await host(key).evaluate(root => {
      const re = /ppt-master|skills[\\/]ppt-master|src[\\/]assets[\\/]ppt-master|55c6df11|hugohe3|consulting-decision|editorial_bleed:|presentation_core:|sourcePath/i
      const badTexts = []
      for (const el of root.querySelectorAll('[data-slide-stage]')) {
        const t = el.innerText || ''
        if (re.test(t)) badTexts.push(t.slice(0, 160))
      }
      const badTitles = Array.from(root.querySelectorAll('[title]'))
        .map(el => el.getAttribute('title') || '')
        .filter(t => re.test(t))
      const badDomAttrs = []
      for (const el of root.querySelectorAll('[data-layout-ref], [data-template-sha256]')) badDomAttrs.push(el.tagName)
      return { badTexts, badTitles, badDomAttrs }
    })
    assert.deepEqual(leaks, { badTexts: [], badTitles: [], badDomAttrs: [] }, `user-visible ppt-master leak at ${label}: ` + JSON.stringify(leaks))
  }
  const confirmImageSourceUi = async (key, sources = ['svg']) => {
    await waitStage(key, 'imagesource')
    await visibleLeakCheck(key, 'imagesource')
    for (const s of sources) {
      const box = host(key).locator(`[data-source-option="${s}"] input[type="checkbox"]`)
      if (!(await box.isChecked())) await box.check()
    }
    await host(key).locator('[data-image-source-confirm]').click()
    await waitStage(key, 'preview')
  }
  const runPreviewGenerate = async (key) => {
    const st = await host(key).locator('[data-slide-stage]').first().getAttribute('data-slide-stage')
    if (st === 'imagesource') await confirmImageSourceUi(key, ['svg'])
    await waitStage(key, 'preview')
    await visibleLeakCheck(key, 'preview')
    await host(key).getByRole('button', { name: /开始生成/ }).click()
    await waitStage(key, 'done', 30000)
    await visibleLeakCheck(key, 'done')
  }

  // =====================================================================
  // Part 1: R4 Agent SVG 边界（合法/恶意/超时/过期）+ 复杂路径局部栅格化 + R5 Canvas 截图与视觉门控
  // =====================================================================
  const part1 = await page.evaluate(async () => {
    const { composeAgentPageSvg } = await import('/src/views/office/components/slidePlanner.ts')
    const { captureDeckScreenshots, runVisualReview } = await import('/src/views/office/components/slideReview.ts')
    const { compileTemplatePage } = await import('/src/views/office/components/pptMaster.ts')
    const { findSlideTheme } = await import('/src/views/office/components/slideTheme.ts')
    const { lightrAgentService } = await import('/src/services/lightrAgentService.ts')

    const theme = findSlideTheme('minimal')
    const item = { kind: 'cover', title: '定制视觉主张封面', subtitle: '验证模型直出 SVG 原生转换', points: ['重点支撑说明'] }
    const spec = { topic: '定制', projectType: '', audience: '', focus: [], theme, pages: [item] }
    const basePlan = { pageIndex: 0, intent: 'hook', claim: item.title, visualFocus: item.title, layoutRef: 'editorial_bleed:hero_full', layoutFamily: 'full-bleed', treatment: 'statement', needsImage: false, useLocalSvg: false, nativeChart: false, nativeTable: false, nativeSmartart: false, preserve: [], preserveTexts: [], whitespace: 'generous', reason: 'test' }

    window.__mock.agentSvgMode = 'custom'
    const good = await composeAgentPageSvg({ spec, item, plan: basePlan, referenceSvg: '<svg/>', styleId: 'consulting-decision' }, new AbortController().signal)

    window.__mock.agentSvgMode = 'malicious'
    const bad = await composeAgentPageSvg({ spec, item, plan: basePlan, referenceSvg: '<svg/>', styleId: 'consulting-decision' }, new AbortController().signal)
    window.__mock.agentSvgMode = 'off'

    const origComplete = lightrAgentService.complete
    lightrAgentService.complete = async () => {
      await new Promise(r => setTimeout(r, 400))
      return { text: good?.svg || '<svg viewBox="0 0 1280 720"><text x="10" y="30">慢响应</text></svg>', model: 'm', provider: 'p' }
    }
    const t0 = performance.now()
    const slow = await composeAgentPageSvg({ spec, item, plan: basePlan, referenceSvg: '<svg/>', styleId: 's' }, new AbortController().signal, { timeoutMs: 60 })
    const slowElapsed = performance.now() - t0

    const stale = await composeAgentPageSvg({ spec, item, plan: basePlan, referenceSvg: '<svg/>', styleId: 's' }, new AbortController().signal, { isStale: () => true })
    lightrAgentService.complete = origComplete

    // R5：第 1 页注入低对比与文字重叠，另两页使用不同干净版式
    const pages = []
    const shotRefs = ['presentation_core:title_content', 'presentation_core:two_content', 'presentation_core:hero_statement']
    for (let i = 1; i <= 3; i++) {
      const p = i === 3
        ? { ...item, kind: 'content', title: `截图测试第${i}页`, subtitle: '唯一焦点留白结论' }
        : { ...item, kind: 'content', title: `截图测试第${i}页`, points: ['内容要点一', '内容要点二'] }
      const compiled = await compileTemplatePage({ spec: { ...spec, pages: [p] }, item: p, pageId: `shot-${i}`, layoutRef: shotRefs[i - 1] })
      pages.push(compiled.page)
    }
    pages[0].elements[0].fill = pages[0].background
    pages[0].elements.push({ id: 'extra-occ', x: pages[0].elements[0].x, y: pages[0].elements[0].y, width: 300, text: '叠加遮挡', fontSize: 26, fill: '#000000' })

    const shots = await captureDeckScreenshots(pages, { fullPageNumbers: [1] })
    const beforeNonTargets = [JSON.stringify(pages[1]), JSON.stringify(pages[2])]
    window.__mock.visionReviewReply = { issues: [] }
    window.__mock.visionReviewCalls.length = 0
    const visionRun = await runVisualReview(pages, {
      visionReview: true,
      theme,
      captureScreenshots: true,
      loadSettings: async () => ({ provider: 'openai', model: 'mock-vl', apiKey: '', baseUrl: '', models: [{ id: 'mock-vl', supportsVision: true }] }),
    })
    const visionCallsSnapshot = window.__mock.visionReviewCalls.slice()

    // supportsVision=false 时即使用户勾选 visionReview 也不得调用视觉模型、不得声称截图审查
    window.__mock.visionReviewCalls.length = 0
    const unsupportedVisionRun = await runVisualReview(pages, {
      visionReview: true,
      theme,
      captureScreenshots: true,
      loadSettings: async () => ({ provider: 'openai', model: 'text-only', apiKey: '', baseUrl: '', models: [{ id: 'text-only', supportsVision: false }] }),
    })
    const unsupportedVisionCalls = window.__mock.visionReviewCalls.length

    // visionReview:false 时绝不外发截图
    window.__mock.visionReviewCalls.length = 0
    const nonVisionRun = await runVisualReview(pages, {
      visionReview: false,
      theme,
      captureScreenshots: true,
      loadSettings: async () => ({ provider: 'openai', model: 'mock-vl', apiKey: '', baseUrl: '', models: [{ id: 'mock-vl', supportsVision: true }] }),
    })
    const nonVisionCalls = window.__mock.visionReviewCalls.length

    const complexPage = (await compileTemplatePage({
      spec, item, pageId: 'complex-svg',
      svgOverride: `<svg viewBox="0 0 960 540"><rect width="960" height="540" fill="#FFFFFF"/><path d="M10 10 C80 0 160 60 200 30 L200 120 L10 120 Z" fill="#2563EB"/><text x="40" y="300" font-size="28" fill="#111111">定制视觉主张封面</text></svg>`,
      rasterizeComplex: async () => window.__photoDataUrl,
    })).page

    return {
      goodOk: Boolean(good && good.svg.includes('定制视觉主张封面')),
      badRejected: bad === null,
      slowRejected: slow === null && slowElapsed < 300,
      staleRejected: stale === null,
      shotsCaptured: shots.snapshot.captured,
      thumbCount: shots.snapshot.thumbnails.length,
      contactSheetJpg: Boolean(shots.snapshot.contactSheet?.startsWith('data:image/jpeg;base64,')),
      fullPngCount: shots.fullPngs.size,
      visionModelUsed: visionRun.report.visualModelUsed,
      visionSentImages: visionCallsSnapshot[0]?.imageCount ?? 0,
      visionAllowFlag: visionCallsSnapshot[0]?.allowImages,
      nonTarget1Unchanged: JSON.stringify(visionRun.pages[1]) === beforeNonTargets[0] && visionRun.pages[1] === pages[1],
      nonTarget2Unchanged: JSON.stringify(visionRun.pages[2]) === beforeNonTargets[1],
      visionRepairedPages: visionRun.report.repairedPages,
      unsupportedVisionUsed: unsupportedVisionRun.report.visualModelUsed,
      unsupportedVisionNote: unsupportedVisionRun.report.visualModelNote,
      unsupportedVisionCalls,
      nonVisionUsed: nonVisionRun.report.visualModelUsed,
      nonVisionNote: nonVisionRun.report.visualModelNote,
      nonVisionCalls,
      complexFallbackKinds: complexPage.design?.fallbacks.map(f => f.kind) ?? [],
      complexHasRasterImage: (complexPage.images?.length ?? 0) >= 1,
      complexTextNative: complexPage.elements.some(e => e.text === '定制视觉主张封面'),
    }
  })

  assert.ok(part1.goodOk, 'valid agent SVG accepted')
  assert.ok(part1.badRejected && part1.slowRejected && part1.staleRejected, 'invalid/timeout/stale SVG must be rejected: ' + JSON.stringify(part1))
  assert.ok(part1.shotsCaptured && part1.thumbCount === 3 && part1.contactSheetJpg && part1.fullPngCount === 1, 'screenshots captured: ' + JSON.stringify(part1))
  assert.equal(part1.visionModelUsed, true)
  assert.ok(part1.visionSentImages >= 2 && part1.visionAllowFlag === true, 'vision model received contact sheet + page screenshots with explicit allowImages=true')
  assert.ok(part1.visionRepairedPages.length >= 1 && part1.visionRepairedPages.every(n => n === 1), 'injected issues reported on specific page 1 only: ' + JSON.stringify(part1.visionRepairedPages))
  assert.ok(part1.nonTarget1Unchanged && part1.nonTarget2Unchanged, 'vision repair touches only target pages')
  assert.equal(part1.unsupportedVisionUsed, false)
  assert.equal(part1.unsupportedVisionCalls, 0, 'supportsVision=false must make zero model image calls')
  assert.ok(!part1.unsupportedVisionNote.includes('已使用视觉模型审查'), 'supportsVision=false must not claim vision review')
  assert.equal(part1.nonVisionUsed, false)
  assert.equal(part1.nonVisionCalls, 0)
  assert.ok(part1.nonVisionNote.includes('未进行视觉模型截图审查'))
  assert.ok(part1.complexFallbackKinds.includes('raster') && part1.complexHasRasterImage && part1.complexTextNative, 'complex path locally rasterized while text stays native: ' + JSON.stringify(part1.complexFallbackKinds))
  console.log('Part 1 (R4 agent SVG limits + local fallback, R5 screenshots/vision gating) passed')

  // =====================================================================
  // Part 2: R3 同一大纲的图文丰富版 vs 无外部图片版 + R2 卡片/样页溯源
  // =====================================================================
  const richOutline = {
    topic: '绿色制造转型',
    pages: [
      { kind: 'cover', title: '绿色制造转型方案', subtitle: '工厂低碳升级路径' },
      { kind: 'content', title: '屋顶光伏与厂区储能场景', points: ['厂区屋顶铺设分布式光伏板', '配套储能系统平抑用电峰值'], imageQuery: 'factory solar roof' },
      { kind: 'comparison', title: '自建储能对比合同能源管理', columns: [{ title: '自建模式', points: ['一次性投入高', '长期收益归业主'] }, { title: '合同能源管理', points: ['零初始投入', '按节能收益分成'] }] },
      { kind: 'content', title: '零碳园区智能微网运行实景', points: ['风光储充一体化协同调度'] },
      { kind: 'chart', title: '改造前后单位能耗对比', chart: { type: 'bar', categories: ['改造前', '改造后'], series: [{ name: 'kWh/件', values: [18, 12] }] }, note: '单耗下降约三分之一' },
    ],
  }

  await page.evaluate(o => { window.__mock.createReplies.push(o) }, richOutline)
  await page.evaluate(() => window.__mountEditor('rich-doc', 'rich-host'))
  await page.waitForTimeout(400)

  await sendChat('rich-host', '帮我制作一份绿色制造转型汇报演示')
  await waitStage('rich-host', 'outline')
  await host('rich-host').getByRole('button', { name: '确认大纲', exact: true }).click()
  await waitStage('rich-host', 'template')

  // 模板卡片隐藏一切内部模板标识与引擎名，不放在 DOM data 属性或悬浮 title 中
  await visibleLeakCheck('rich-host', 'template')
  assert.equal(await host('rich-host').locator('[data-provenance-caption]').count(), 0)

  await host('rich-host').locator('[data-slide-stage="template"] .grid button').nth(1).click()
  await waitStage('rich-host', 'imagesource')
  await visibleLeakCheck('rich-host', 'imagesource')
  assert.equal(await host('rich-host').locator('[data-image-source-question]').innerText(), '这份 PPT 的图片从哪里来？')
  const askedInChat = await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('office:slide-creation:v1:office-slide-rich-doc'))
    return s?.transcript?.some(m => m.role === 'assistant' && m.content.includes('这份 PPT 的图片从哪里来？'))
  })
  assert.equal(askedInChat, true, 'Agent chat transcript explicitly asks 这份 PPT 的图片从哪里来？')
  assert.equal(await host('rich-host').locator('[data-image-source-confirm]').isDisabled(), true, 'confirm disabled until user explicitly selects source')
  assert.equal(await host('rich-host').locator('[data-source-option="generate"] input[type="checkbox"]').isDisabled(), true, 'unconfigured AI generation disabled in image-source step')

  // “不配图”与其他来源互斥；多选 SVG+联网后二者同时保留
  await host('rich-host').locator('[data-source-option="web"] input[type="checkbox"]').check()
  await host('rich-host').locator('[data-source-option="none"] input[type="checkbox"]').check()
  assert.equal(await host('rich-host').locator('[data-source-option="web"] input[type="checkbox"]').isChecked(), false, 'choosing none unchecks web')
  await host('rich-host').locator('[data-source-option="web"] input[type="checkbox"]').check()
  await host('rich-host').locator('[data-source-option="svg"] input[type="checkbox"]').check()
  assert.equal(await host('rich-host').locator('[data-source-option="web"] input[type="checkbox"]').isChecked(), true)
  assert.equal(await host('rich-host').locator('[data-source-option="svg"] input[type="checkbox"]').isChecked(), true, 'multi-select keeps both SVG and web checked')
  assert.equal(await host('rich-host').locator('[data-source-option="none"] input[type="checkbox"]').isChecked(), false, 'choosing source unchecks none')

  // 确认前：不能样页、不写画布、不调用任何图片服务（勾选选项本身也不触发）
  const preConfirmExternal = await page.evaluate(() => ({ ...window.__mock.externalCalls }))
  const preConfirmCommits = await page.evaluate(() => window.__mock.commits.length)
  assert.equal(await host('rich-host').getByRole('button', { name: /先看样页/ }).count(), 0, 'no sample button in unconfirmed imagesource step')
  assert.equal(await host('rich-host').getByRole('button', { name: /开始生成/ }).count(), 0, 'no generate button in unconfirmed imagesource step')
  // 文字“直接生成”也不可绕过
  await sendChat('rich-host', '直接生成')
  await page.waitForTimeout(400)
  assert.equal(await host('rich-host').locator('[data-slide-stage="imagesource"]').isVisible(), true, 'text 直接生成 blocked inside imagesource step')
  assert.deepEqual(await page.evaluate(() => window.__mock.externalCalls), preConfirmExternal, 'zero image service calls before source confirmation')
  assert.equal(await page.evaluate(() => window.__mock.commits.length), preConfirmCommits, 'zero slide writes before source confirmation')

  const beforeRichExternal = await page.evaluate(() => ({ ...window.__mock.externalCalls }))
  await host('rich-host').locator('[data-image-source-confirm]').click()
  await waitStage('rich-host', 'preview')
  assert.deepEqual(await page.evaluate(() => window.__mock.externalCalls), preConfirmExternal, 'source confirmation itself called no image service')
  assert.equal(await host('rich-host').getByRole('checkbox', { name: '联网配图' }).isChecked(), true, 'confirmed web source applied in preview')
  assert.equal(await host('rich-host').getByRole('checkbox', { name: 'SVG 插画' }).isChecked(), true, 'confirmed SVG source applied in preview')
  await visibleLeakCheck('rich-host', 'preview-after-source-confirm')

  await host('rich-host').getByRole('button', { name: /先看样页/ }).click()
  await host('rich-host').locator('text=/样页已就绪/').waitFor({ timeout: 20000 })
  await visibleLeakCheck('rich-host', 'preview-samples-ready')
  assert.equal(await host('rich-host').locator('[data-sample-source]').count(), 0, 'sample view no longer renders sourcePath/sha provenance line')

  await host('rich-host').getByRole('button', { name: /开始生成/ }).click()
  await waitStage('rich-host', 'done', 40000)
  await visibleLeakCheck('rich-host', 'done-rich')
  assert.equal(await host('rich-host').locator('[data-done-provenance]').count(), 0)

  const richDraft = await draftOf('rich-doc')
  const afterRichExternal = await page.evaluate(() => ({ ...window.__mock.externalCalls }))
  assert.ok(afterRichExternal.image_search > beforeRichExternal.image_search, 'rich version used permitted external image search')
  const richNonCoverImages = richDraft.slides.slice(1).filter(s => (s.images?.length ?? 0) > 0)
  assert.ok(richNonCoverImages.length >= 1, 'rich version has at least one non-cover image page')
  const richNonCoverRefs = richNonCoverImages.map(s => s.design?.layoutRef || '')
  assert.ok(richNonCoverRefs.some(r => /hero_side_scrim|hero_full|editorial_split|picture_caption|title_picture/.test(r)), 'rich version contains full-bleed or asymmetric image-text layout: ' + richNonCoverRefs.join(','))
  const cmpPage = richDraft.slides.find(s => s.title === '自建储能对比合同能源管理')
  assert.ok(cmpPage && (cmpPage.images?.length ?? 0) === 0, 'comparison page kept free of decorative images')
  const richReview = await page.evaluate(async slides => {
    const { reviewDeckVisuals } = await import('/src/views/office/components/slideReview.ts')
    return reviewDeckVisuals(slides).issues.filter(i => i.kind === 'occlusion' && (i.message.includes('图表') || i.message.includes('表格')))
  }, richDraft.slides)
  assert.deepEqual(richReview, [], 'no text obscuring charts/tables on rich version')

  // R3/R4 分栏图片适配几何回归（对应实测第 2 页 editorial_split 标题右缘 384 压到 x=333 图片、图越过中分线 414 的问题）
  const richColumnCheck = await page.evaluate(async slides => {
    const { LAYOUT_ASSET_MAP } = await import('/src/views/office/components/pptMaster.ts')
    const { measureTextHeight } = await import('/src/views/office/components/slideQc.ts')
    const overlap = (a, b) => {
      const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
      const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
      return w > 0 && h > 0 ? w * h : 0
    }
    const failures = []
    const summary = []
    slides.forEach((s, idx) => {
      const layoutRef = s.design?.layoutRef ?? ''
      const info = LAYOUT_ASSET_MAP[layoutRef]
      const hasFullBleedBg = (s.images ?? []).some(im => im.width * im.height >= 0.85 * 960 * 540)
      for (const im of s.images ?? []) {
        const isFullBleed = im.width * im.height >= 0.85 * 960 * 540
        if (isFullBleed) continue // 全幅背景图+蒙版页允许文字叠在蒙版上方
        if (!['cover', 'contain'].includes(im.fit)) failures.push(`p${idx + 1} stretching fit=${im.fit}`)
        if (im.x < -0.5 || im.y < -0.5 || im.x + im.width > 960.5 || im.y + im.height > 540.5) {
          failures.push(`p${idx + 1} image out of canvas ${JSON.stringify(im)}`)
        }
        for (const el of s.elements) {
          if (!el.text.trim()) continue
          const box = { x: el.x, y: el.y, width: el.width, height: measureTextHeight(el) }
          const ov = overlap(box, im)
          if (ov > 0.5) failures.push(`p${idx + 1} (${layoutRef}) text「${el.text.slice(0, 12)}」[${el.x},${box.y},${el.width},${Math.round(box.height)}] overlaps image [${im.x},${im.y},${im.width},${im.height}] area=${Math.round(ov)}`)
        }
        if (layoutRef === 'presentation_core:editorial_split') {
          if (im.x < 443.5) failures.push(`p${idx + 1} editorial_split image x=${im.x} left of right slot 444 (crosses rail 414..417)`)
          if (im.x + im.width > 913) failures.push(`p${idx + 1} editorial_split image right ${im.x + im.width} beyond slot right 912`)
          const titleEl = s.elements.find(e => e.text.includes(s.title.slice(0, 4)) || e === s.elements[0])
          if (titleEl && titleEl.x + titleEl.width > im.x - 20) {
            failures.push(`p${idx + 1} title right ${titleEl.x + titleEl.width} too close to/overlapping image x ${im.x}`)
          }
        }
        if (layoutRef === 'presentation_core:picture_caption') {
          if (im.x + im.width > 612.5) failures.push(`p${idx + 1} picture_caption image right ${im.x + im.width} crosses into right text panel (642)`)
        }
      }
      if ((s.images?.length ?? 0) > 0) {
        summary.push({ page: idx + 1, layoutRef, polarity: info?.polarity, imgs: s.images.map(im => [Math.round(im.x), Math.round(im.y), Math.round(im.width), Math.round(im.height), im.fit]), titleBox: s.elements[0] ? [s.elements[0].x, s.elements[0].y, s.elements[0].width] : null })
      }
    })
    const roof = slides.find(s => s.title === '屋顶光伏与厂区储能场景')
    return { failures, summary, roofHasImage: (roof?.images?.length ?? 0) > 0, roofLayout: roof?.design?.layoutRef }
  }, richDraft.slides)
  assert.ok(richColumnCheck.roofHasImage, 'rich version page 2 屋顶光伏与厂区储能场景 has image')
  assert.deepEqual(richColumnCheck.failures, [], 'column picture geometry regression failures: ' + JSON.stringify({ failures: richColumnCheck.failures, summary: richColumnCheck.summary }))
  console.log('  column picture geometry check summary: ' + JSON.stringify(richColumnCheck.summary))
  await page.evaluate(() => window.__unmountEditor('rich-host'))

  // 无外部图片版：默认联网关、图库关、生图关，再显式关闭本地 SVG 插画
  await page.evaluate(o => { window.__mock.createReplies.push(o) }, richOutline)
  await page.evaluate(() => window.__mountEditor('offline-doc', 'offline-host'))
  await page.waitForTimeout(400)
  await sendChat('offline-host', '帮我制作一份绿色制造转型汇报演示')
  await waitStage('offline-host', 'outline')
  await host('offline-host').getByRole('button', { name: '确认大纲', exact: true }).click()
  await waitStage('offline-host', 'template')
  await host('offline-host').locator('[data-slide-stage="template"] .grid button').nth(1).click()
  await waitStage('offline-host', 'imagesource')
  const beforeOfflineExternal = await page.evaluate(() => ({ ...window.__mock.externalCalls }))
  // 文字回复“不配图”：确认后直接进入 preview，不调用任何图片服务
  await sendChat('offline-host', '不配图')
  await waitStage('offline-host', 'preview')
  assert.deepEqual(await page.evaluate(() => window.__mock.externalCalls), beforeOfflineExternal, 'text confirmation of 不配图 made zero image calls')
  assert.equal(await host('offline-host').getByRole('checkbox', { name: '联网配图' }).isChecked(), false)
  assert.equal(await host('offline-host').getByRole('checkbox', { name: 'SVG 插画' }).isChecked(), false, 'explicit 不配图 kept SVG off after text confirm')
  await host('offline-host').getByRole('button', { name: /开始生成/ }).click()
  await waitStage('offline-host', 'done', 30000)
  const afterOfflineExternal = await page.evaluate(() => ({ ...window.__mock.externalCalls }))
  assert.deepEqual(afterOfflineExternal, beforeOfflineExternal, 'no-external-image version made ZERO external image IPC requests')
  const offlineDraft = await draftOf('offline-doc')
  assert.ok(offlineDraft.slides.every(s => (s.images?.length ?? 0) === 0), 'with SVG off and web off every page has zero bitmap images')
  assert.ok(offlineDraft.slides.every(s => s.elements.length > 0 && s.title), 'image-free pages still have designed native content, never blank')
  // 内部溯源保留：每页 design.provenance / templateSha256 可溯源到真实资源；可见备注无 ppt-master 痕迹
  const provenanceCheck = await page.evaluate(async (slides) => {
    const { getLayoutAsset } = await import('/src/views/office/components/pptMaster.ts')
    return {
      internalOk: slides.every(s => s.design?.provenance?.commit === '55c6df11c0f2655093904960d2f6692027ae124f'
        && s.design?.templateSha256 === getLayoutAsset(s.design.layoutRef)?.sha256),
      notesClean: slides.every(s => !/ppt-master|skills[\\/]ppt-master|55c6df11|editorial_bleed:|presentation_core:/i.test(s.notes || '')),
      richInternal: JSON.parse(localStorage.getItem('lightr.office.slideDraft.v2.rich-doc')).slides.every(s => s.design?.provenance?.commit === '55c6df11c0f2655093904960d2f6692027ae124f'),
    }
  }, offlineDraft.slides)
  assert.ok(provenanceCheck.internalOk && provenanceCheck.notesClean && provenanceCheck.richInternal, 'internal provenance kept while visible notes hidden: ' + JSON.stringify(provenanceCheck))
  // 真实图片引用与署名必须保留（联网图 mock 作者 MockPhoto / Openverse · CC BY）
  const richCredits = richDraft.slides.filter(s => (s.images?.length ?? 0) > 0).map(s => ({ credits: s.images.map(i => i.credit), notes: s.notes }))
  assert.ok(richCredits.length > 0 && richCredits.every(r => r.credits.every(c => typeof c === 'string' && c.length > 0) && r.notes.includes('MockPhoto')), 'real image credits kept on pages and notes: ' + JSON.stringify(richCredits))
  await page.evaluate(() => window.__unmountEditor('offline-host'))
  console.log('Part 2 (R3 rich vs no-external-image, R2 card/sample provenance) passed')

  // =====================================================================
  // Part 3: R1 统一多轮路径：新建 → 续写3页(含丢回执重试幂等) → 关闭重开 → 插页 → 空白页与撤销 → MCP委派 → 重设指定页 → 降级回退 → 冲突保护 → 精确文字ACP
  // =====================================================================
  await page.evaluate(() => window.__mountEditor('life-doc', 'life-host'))
  await page.waitForTimeout(300)

  const initialOutline = {
    topic: '供应链数字化',
    pages: [
      { kind: 'cover', title: '供应链数字化蓝图', subtitle: '从计划到交付的端到端升级' },
      { kind: 'content', title: '当前供应链协同痛点', points: ['需求预测准确率偏低', '供应商交期数据不透明', '库存周转天数偏高'] },
      { kind: 'kpi', title: '一期核心指标目标', cards: [{ value: '+15%', label: '预测准确率提升' }, { value: '-8天', label: '库存周转缩短' }, { value: '98%', label: '订单可视率' }] },
    ],
  }
  await page.evaluate(o => { window.__mock.createReplies.push(o) }, initialOutline)
  await sendChat('life-host', '帮我制作一份供应链数字化汇报演示')
  await waitStage('life-host', 'outline')
  await host('life-host').getByRole('button', { name: '确认大纲', exact: true }).click()
  await waitStage('life-host', 'template')
  await host('life-host').locator('[data-slide-stage="template"] .grid button').nth(2).click()
  await runPreviewGenerate('life-host')

  const afterCreateDraft = await draftOf('life-doc')
  assert.equal(afterCreateDraft.slides.length, 3)
  const initialThemeBg = afterCreateDraft.design?.style?.theme?.background
  const themeName = afterCreateDraft.design?.style?.theme?.name
  const chosenStyleId = afterCreateDraft.design?.style?.styleId
  assert.ok(initialThemeBg && chosenStyleId, 'deck design state persisted with theme and styleId')
  assert.equal(await host('life-host').locator('[data-review-scope]').getAttribute('data-vision-used'), '0', 'without vision authorization card explicitly shows rule-only scope')

  // 用户手工修改第 1 页演讲者备注（真实 UI textarea）并等待防抖同步
  await host('life-host').locator('.thumb').nth(0).click()
  await host('life-host').locator('textarea.notes-input').fill('用户手工备注-绝对要保留')
  await page.waitForTimeout(700)
  assert.ok((await serverSlidesOf('life-doc'))[0].notes.includes('用户手工备注-绝对要保留'), 'manual edit synced to server before AI continuation')

  // 1) 续写 3 页（模型故意混一个 reuse 干扰项；第 2 张模拟“服务端已写入但回执丢失”）
  const acpBeforeContinue = await page.evaluate(() => window.__mock.acpPrompts.length)
  await page.evaluate(() => {
    window.__mock.additionalReplies.push([
      { kind: 'content', title: '续写-智能计划排产', points: ['基于实时订单动态排产', '缩短计划变更响应时间'], imageQuery: 'smart factory dashboard' },
      { reuse: 1 },
      { kind: 'content', title: '续写-供应商协同门户', points: ['供应商在线确认交期', '异常自动预警与闭环'] },
      { kind: 'chart', title: '续写-库存周转趋势目标', chart: { type: 'line', categories: ['Q1', 'Q2', 'Q3'], series: [{ name: '周转天数', values: [42, 37, 33] }] } },
    ])
  })
  await sendChat('life-host', '继续生成 3 页')
  await waitStage('life-host', 'outline')
  assert.equal(await page.evaluate(() => window.__mock.acpPrompts.length), acpBeforeContinue, 'continue request did NOT fall through to normal ACP editing')
  assert.equal(await host('life-host').locator('[data-slide-stage="outline"] ol > li').count(), 3, 'outline card displays ONLY the 3 new pages (reuse filtered, existing pages not listed)')

  await host('life-host').getByRole('button', { name: '确认大纲', exact: true }).click()
  await waitStage('life-host', 'preview')
  const previewHeader = await host('life-host').locator('[data-slide-stage="preview"]').innerText()
  assert.ok(!themeName || previewHeader.includes(themeName), `preview reuses confirmed theme ${themeName}: ${previewHeader}`)

  const beforeResumeIds = (await draftOf('life-doc')).slides.map(s => s.id)
  await page.evaluate(() => { window.__mock.dropOnceForTitle = '续写-供应商协同门户' })
  await host('life-host').getByRole('button', { name: /开始生成/ }).click()
  await waitStage('life-host', 'paused', 30000)
  assert.ok((await serverSlidesOf('life-doc')).length === 5, 'server actually committed the 2nd continued page despite dropped response')
  assert.equal((await draftOf('life-doc')).slides.length, 4, 'client local canvas has not applied dropped-receipt page yet')

  // 点击“重试”从断点幂等恢复：不产生重复页、不重写原页
  await host('life-host').getByRole('button', { name: '重试', exact: true }).click()
  await waitStage('life-host', 'done', 30000)

  const afterContinueDraft = await draftOf('life-doc')
  assert.equal(afterContinueDraft.slides.length, 6, 'original 3 + continued 3 = 6 pages after retry (no duplicates)')
  assert.equal(new Set(afterContinueDraft.slides.map(s => s.id)).size, 6, 'all page IDs unique after retry')
  assert.deepEqual(afterContinueDraft.slides.slice(0, 3).map(s => s.id), beforeResumeIds, 'original 3 pages kept in exact positions with original IDs')
  assert.ok(afterContinueDraft.slides[0].notes.includes('用户手工备注-绝对要保留'), 'manual note on page 1 preserved through continuation and retry')
  assert.deepEqual(afterContinueDraft.slides.slice(3).map(s => s.title), ['续写-智能计划排产', '续写-供应商协同门户', '续写-库存周转趋势目标'])
  const continueThemeOk = await page.evaluate(async ({ slides, styleId, themeBg }) => {
    const { LAYOUT_ASSET_MAP } = await import('/src/views/office/components/pptMaster.ts')
    const { reviewDeckVisuals } = await import('/src/views/office/components/slideReview.ts')
    const newSlides = slides.slice(3)
    const polarityOk = newSlides.every(s => s.design?.styleId === styleId && (s.elements.length + (s.charts?.length ?? 0) + (s.tables?.length ?? 0)) >= 2 &&
      (LAYOUT_ASSET_MAP[s.design?.layoutRef]?.polarity === 'dark'
        ? s.background !== '#ffffff' || (s.images?.length ?? 0) > 0
        : s.background.toLowerCase() === themeBg.toLowerCase()))
    const review = reviewDeckVisuals(slides)
    const contrastIssues = review.issues.filter(i => i.kind === 'contrast')
    const detail = newSlides.map(s => ({ title: s.title, ref: s.design?.layoutRef, polarity: LAYOUT_ASSET_MAP[s.design?.layoutRef]?.polarity, styleId: s.design?.styleId, bg: s.background, imgs: s.images?.length ?? 0, els: s.elements.length }))
    return { polarityOk, detail, contrastIssues: contrastIssues.map(i => `p${i.pageNumber}:${i.message}`) }
  }, { slides: afterContinueDraft.slides, styleId: chosenStyleId, themeBg: initialThemeBg })
  assert.ok(continueThemeOk.polarityOk, 'continued pages inherit confirmed styleId and matching theme/polarity background: ' + JSON.stringify({ chosenStyleId, initialThemeBg, detail: continueThemeOk.detail }))
  assert.deepEqual(continueThemeOk.contrastIssues, [], 'no contrast failures on deck after continuation')
  assert.ok(afterContinueDraft.slides[5].charts?.length >= 1 || afterContinueDraft.slides[5].elements.some(e => e.text), 'continued chart page rendered natively (chart or native text)')

  // 2) 关闭重开 → 手工修改仍在 → 在第 2 页后插入一页
  await page.evaluate(() => window.__unmountEditor('life-host'))
  await page.evaluate(() => window.__mountEditor('life-doc', 'life-host-2'))
  await page.waitForTimeout(400)
  const afterReopenDraft = await draftOf('life-doc')
  assert.equal(afterReopenDraft.slides.length, 6, 'reopened deck restored from persisted draft')
  assert.ok(afterReopenDraft.slides[0].notes.includes('用户手工备注-绝对要保留'), 'manual note survives close & reopen')

  const sixIds = afterReopenDraft.slides.map(s => s.id)
  await page.evaluate(() => {
    window.__mock.additionalReplies.push([
      { kind: 'content', title: '供应链韧性缓冲机制', points: ['关键物料双源供应策略', '区域安全库存动态水位', '极端扰动下替代物流方案'] },
    ])
  })
  await sendChat('life-host-2', '在第 2 页后插入一页供应链韧性的页面')
  await waitStage('life-host-2', 'outline')
  assert.equal(await host('life-host-2').locator('[data-slide-stage="outline"] ol > li').count(), 1)
  await host('life-host-2').getByRole('button', { name: '确认大纲', exact: true }).click()
  await runPreviewGenerate('life-host-2')

  const afterInsertDraft = await draftOf('life-doc')
  assert.equal(afterInsertDraft.slides.length, 7)
  assert.equal(afterInsertDraft.slides[2].title, '供应链韧性缓冲机制', 'new page inserted at exact index 2 (after page 2), got ' + afterInsertDraft.slides.map(s => s.title).join('|'))
  assert.deepEqual(afterInsertDraft.slides.filter((_, i) => i !== 2).map(s => s.id), sixIds, 'all original 6 pages keep exact relative order and IDs')
  assert.equal(afterInsertDraft.slides[2].design?.styleId, chosenStyleId, 'inserted page inherits confirmed styleId')
  assert.equal(afterInsertDraft.design?.style?.theme?.background, initialThemeBg, 'inserted page preserves deck confirmed theme in design state')

  // 3) 显式位置空白页（先把激活页切到最后一页，证明按指令而非激活页定位）→ 撤销只移除空白页
  await host('life-host-2').locator('.thumb').nth(6).click()
  await sendChat('life-host-2', '在第 2 页后插入一页空白页')
  await page.waitForFunction(() => {
    const d = JSON.parse(localStorage.getItem('lightr.office.slideDraft.v2.life-doc'))
    return d.slides.length === 8 && d.slides[2].elements.length === 0
  })
  const afterBlank = await draftOf('life-doc')
  assert.deepEqual(afterBlank.slides.filter((_, i) => i !== 2), afterInsertDraft.slides, 'blank page inserted exactly at index 2 without touching any other page')

  await host('life-host-2').locator('button[title="撤销 AI 修改"]').click()
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('lightr.office.slideDraft.v2.life-doc')).slides.length === 7)
  await page.waitForFunction(expected => {
    const d = JSON.parse(localStorage.getItem('lightr.office.slideDraft.v2.life-doc'))
    return JSON.stringify(d.slides) === JSON.stringify(expected)
  }, afterInsertDraft.slides)
  console.log('  explicit blank insert at requested position + undo verified')

  // 4) MCP 非空白 add_slide 委派事件：展示待确认新增大纲、ack、幂等去重，确认后才写入
  await page.evaluate(() => {
    const detail = { requestId: 'mcp-req-fixed-1', operationId: 'mcpop001', deckId: 'office-slide-life-doc', kind: 'continue', title: '外部宏观风险', instruction: '补充外部宏观风险应对一页' }
    window.dispatchEvent(new CustomEvent('lightr:slide-design-request', { detail }))
    window.dispatchEvent(new CustomEvent('lightr:slide-design-request', { detail: { ...detail, instruction: '重复投递不应新建任务' } }))
  })
  try {
    await waitStage('life-host-2', 'outline', 10000)
  } catch (err) {
    const diag = await page.evaluate(() => ({
      stages: Array.from(document.querySelectorAll('[data-slide-stage]')).map(el => el.getAttribute('data-slide-stage')),
      alerts: Array.from(document.querySelectorAll('[role="alert"]')).map(el => el.textContent),
      creation: JSON.parse(localStorage.getItem('office:slide-creation:v1:office-slide-life-doc') || 'null'),
      acked: window.__mock.ackedIds,
    }))
    throw new Error('MCP outline timeout: ' + JSON.stringify({ stages: diag.stages, alerts: diag.alerts, acked: diag.acked, stage: diag.creation?.stage, note: diag.creation?.note, op: diag.creation?.operation }) + ' | ' + String(err))
  }
  assert.equal((await draftOf('life-doc')).slides.length, 7, 'MCP delegated non-blank request did NOT insert page before confirmation')
  assert.equal(await host('life-host-2').locator('[data-slide-stage="outline"] ol > li').count(), 1, 'duplicate requestId not planned twice')
  await page.waitForFunction(() => window.__mock.ackedIds.includes('mcp-req-fixed-1'))
  await host('life-host-2').getByRole('button', { name: '确认大纲', exact: true }).click()
  await runPreviewGenerate('life-host-2')
  assert.equal((await draftOf('life-doc')).slides.length, 8, 'confirmed MCP continuation appended exactly 1 page')
  assert.ok(await page.evaluate(() => window.__mock.completedOpIds.includes('mcpop001')), 'completed design request reported back via slide_design_complete')

  // 5) 局部重设计第 1 页，且注入恶意 Agent SVG（含 <script>/onclick/外链图）→ 安全拒绝并回退原生模板，其他页零改动
  const preRedesign = await draftOf('life-doc')
  const firstIdBefore = preRedesign.slides[0].id
  const firstLayoutBefore = preRedesign.slides[0].design?.layoutRef
  const othersBefore = JSON.stringify(preRedesign.slides.slice(1))
  await page.evaluate(() => { window.__mock.agentSvgMode = 'malicious' })
  await sendChat('life-host-2', '重设第 1 页')
  await waitStage('life-host-2', 'outline')
  await host('life-host-2').getByRole('button', { name: '确认大纲', exact: true }).click()
  await runPreviewGenerate('life-host-2')
  await page.evaluate(() => { window.__mock.agentSvgMode = 'off' })

  const postRedesign = await draftOf('life-doc')
  assert.equal(postRedesign.slides.length, 8)
  assert.equal(postRedesign.slides[0].id, firstIdBefore, 'redesign keeps target page stable ID')
  assert.notEqual(postRedesign.slides[0].design?.layoutRef, firstLayoutBefore, `redesign changes target layoutRef (was ${firstLayoutBefore}, now ${postRedesign.slides[0].design?.layoutRef})`)
  assert.notEqual(postRedesign.slides[0].design?.svgSource, 'agent-svg', 'malicious SVG never applied to page')
  assert.equal(await page.evaluate(() => window.__xssExecuted), undefined, 'script/event payload never executed')
  assert.ok(postRedesign.slides[0].notes.includes('降级说明'), 'fallback explanation recorded in page notes')
  assert.ok(postRedesign.slides[0].elements.length >= 2, 'malicious SVG fallback still produces designed native page')
  assert.equal(JSON.stringify(postRedesign.slides.slice(1)), othersBefore, 'redesign does NOT touch any other pages')
  assert.ok(postRedesign.slides[0].notes.includes('用户手工备注-绝对要保留'), 'redesign preserves manual speaker notes')
  console.log('  redesign stable ID + malicious SVG rejection & native fallback verified')

  // 6) 局部重设计第 2 页，模型返回复杂曲线 SVG → 仅曲线局部栅格化降级，卡片展示降级记录，点击“回退”仅移除该降级层
  const preFallbackPages = (await draftOf('life-doc')).slides
  const thirdPageBeforeFallback = JSON.stringify(preFallbackPages[2])
  await page.evaluate(() => { window.__mock.agentSvgMode = 'complex-path' })
  await sendChat('life-host-2', '重设第 2 页')
  await waitStage('life-host-2', 'outline')
  await host('life-host-2').getByRole('button', { name: '确认大纲', exact: true }).click()
  await runPreviewGenerate('life-host-2')
  await page.evaluate(() => { window.__mock.agentSvgMode = 'off' })

  const afterFallbackDraft = await draftOf('life-doc')
  const page2Fb = afterFallbackDraft.slides[1]
  const rasterFb = (page2Fb.design?.fallbacks ?? []).find(f => f.kind === 'raster')
  assert.ok(rasterFb, 'complex path produced recorded raster fallback on page 2: ' + JSON.stringify(page2Fb.design))
  assert.equal(page2Fb.design?.svgSource, 'agent-svg', 'valid custom SVG page committed as agent-svg')
  assert.ok(page2Fb.elements.some(e => e.text.includes(page2Fb.title.slice(0, 6))), 'page title remains native text even with custom SVG')
  assert.equal(JSON.stringify(afterFallbackDraft.slides[2]), thirdPageBeforeFallback, 'non-target page 3 untouched by fallback redesign')

  const fbList = host('life-host-2').locator('[data-fallback-list]')
  await fbList.waitFor()
  const fbRow = fbList.locator(`[data-fallback-id="${rasterFb.id}"]`)
  await fbRow.waitFor()
  assert.ok((await fbRow.innerText()).includes('第 2 页'), 'fallback UI lists specific 1-based page number')
  const fallbackRecord = rasterFb
  await fbRow.getByRole('button', { name: '回退', exact: true }).click()
  await page.waitForFunction(({ pageId, fid }) => {
    const d = JSON.parse(localStorage.getItem('lightr.office.slideDraft.v2.life-doc'))
    const p = d.slides.find(s => s.id === pageId)
    return p && !(p.design?.fallbacks ?? []).some(f => f.id === fid)
  }, { pageId: page2Fb.id, fid: fallbackRecord.id }, { timeout: 10000 })
  const afterFbRevert = await draftOf('life-doc')
  const revertedPage2 = afterFbRevert.slides.find(s => s.id === page2Fb.id)
  assert.equal(afterFbRevert.slides.length, 8, 'reverting fallback does not add/remove pages')
  assert.ok(revertedPage2.elements.length >= 2, 'reverting fallback keeps native text elements on target page')
  assert.equal(JSON.stringify(afterFbRevert.slides.find(s => s.id === preFallbackPages[2].id)), thirdPageBeforeFallback, 'reverting fallback leaves non-target page 3 byte-identical')
  console.log('  complex-path local rasterization, visible fallback card and targeted revert verified')

  // 7) 生成期间目标页被手工并发修改 → 冲突保护保留手工修改，不覆盖
  await sendChat('life-host-2', '重设第 3 页')
  await waitStage('life-host-2', 'outline')
  await host('life-host-2').getByRole('button', { name: '确认大纲', exact: true }).click()
  await waitStage('life-host-2', 'preview')
  const target3Id = (await draftOf('life-doc')).slides[2].id
  await page.evaluate(id => { window.__mock.injectManualOnReplaceFor = id }, target3Id)
  await host('life-host-2').getByRole('button', { name: /开始生成/ }).click()
  await waitStage('life-host-2', 'paused', 30000)
  const afterConflict = await draftOf('life-doc')
  assert.equal(afterConflict.slides[2].id, target3Id)
  assert.ok(afterConflict.slides[2].notes?.includes('生成期间手工改的新备注'), 'manual edit during generation preserved instead of overwritten: ' + JSON.stringify(afterConflict.slides[2].notes))

  // 8) 精确文字修改仍走普通 ACP
  const acpBeforeDirect = await page.evaluate(() => window.__mock.acpPrompts.length)
  await sendChat('life-host-2', '把第 2 页标题改为 季度运营回顾')
  await page.waitForFunction(n => window.__mock.acpPrompts.length > n, acpBeforeDirect, { timeout: 15000 })
  assert.ok((await page.evaluate(() => window.__mock.acpPrompts.length)) > acpBeforeDirect, 'precise text edit allowed direct ACP path')
  await page.evaluate(() => window.__unmountEditor('life-host-2'))
  console.log('Part 3 (R1 multi-turn continuation/reopen/insert/blank/MCP/redesign/fallback/conflict/ACP) passed')

  // =====================================================================
  // Part 4: R4 PPTX 导出与重开（原生文本/形状/图表/表格独立可编辑，LAYOUT_WIDE 坐标与字号 1:1，备注含溯源）
  // =====================================================================
  await page.evaluate(() => window.__mountEditor('export-doc', 'export-host'))
  await page.waitForTimeout(400)
  const exportOutline = {
    topic: '季度经营分析',
    pages: [
      { kind: 'cover', title: '季度经营分析总结', subtitle: '财务与运营联合发布' },
      { kind: 'content', title: '核心增长驱动因素拆解', points: ['企业客户续约率提升至 92%', '新签渠道贡献三成增量', '交付周期缩短带来口碑复利'] },
      { kind: 'chart', title: '各季度营收稳步增长', chart: { type: 'bar', categories: ['Q1', 'Q2', 'Q3'], series: [{ name: '营收（百万）', values: [120, 156, 198] }] }, note: '逐季加速增长', source: '财务部确认口径' },
      { kind: 'table', title: '重点产品毛利对比表', table: { headers: ['产品线', '毛利率', '同比变化'], rows: [['企业版', '78%', '+4pct'], ['标准版', '62%', '+2pct']] }, subtitle: '企业版毛利领先' },
    ],
  }
  await page.evaluate(o => { window.__mock.createReplies.push(o) }, exportOutline)
  await sendChat('export-host', '帮我制作一份季度经营分析演示')
  await waitStage('export-host', 'outline')
  await host('export-host').getByRole('button', { name: '确认大纲', exact: true }).click()
  await waitStage('export-host', 'template')
  await host('export-host').locator('[data-slide-stage="template"] .grid button').first().click()
  await runPreviewGenerate('export-host')

  await host('export-host').getByRole('button', { name: '文件', exact: true }).click()
  await page.getByText(/^导出 /).first().click()
  await page.waitForFunction(() => (window.__savedPptx?.length || 0) > 0, null, { timeout: 30000 })

  const savedBytes = Uint8Array.from(await page.evaluate(() => window.__savedPptx))
  const zip = await JSZip.loadAsync(savedBytes)
  const presXml = await zip.file('ppt/presentation.xml').async('string')
  assert.match(presXml, /<p:sldSz cx="12192000" cy="6858000"/, 'LAYOUT_WIDE 960x540pt slide size in EMU')

  const slide1Xml = await zip.file('ppt/slides/slide1.xml').async('string')
  const slide2Xml = await zip.file('ppt/slides/slide2.xml').async('string')
  const slide3Xml = await zip.file('ppt/slides/slide3.xml').async('string')
  const slide4Xml = await zip.file('ppt/slides/slide4.xml').async('string')
  assert.ok(slide1Xml.includes('季度经营分析总结'), 'cover title exported as native text')
  assert.ok((slide1Xml.match(/<p:sp>/g) || []).length >= 2, 'cover has native editable shapes/textboxes')
  assert.ok(slide2Xml.includes('企业客户续约率提升至 92%'), 'body text exported as native text')
  assert.ok(slide3Xml.includes('<c:chart'), 'chart exported as native <c:chart> reference (independently editable chart in PPT)')
  assert.ok(slide4Xml.includes('<a:tbl>'), 'table exported as native <a:tbl>')
  const chartParts = Object.keys(zip.files).filter(k => /^ppt\/charts\/chart\d+\.xml$/.test(k))
  assert.ok(chartParts.length >= 1, 'native chart part exists in PPTX package')
  const chartXml = await zip.file(chartParts[0]).async('string')
  assert.ok(chartXml.includes('Q1') && chartXml.includes('120') && chartXml.includes('198'), 'real chart categories and values preserved in native chart XML')
  assert.ok(!chartXml.includes('Actual') && !chartXml.includes('Adoption'), 'template demo series values never leak into chart XML')
  const notesNames = Object.keys(zip.files).filter(k => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(k)).sort()
  assert.ok(notesNames.length >= 4)
  const notesXml = await zip.file(notesNames[0]).async('string')
  // 导出可见内容（含全部 XML/rels 与演讲者备注）不得含 ppt-master、路径、commit、内部模板标识或许可证提示
  const xmlOffenders = []
  for (const name of Object.keys(zip.files)) {
    if (!/\.(xml|rels)$/i.test(name)) continue
    const content = await zip.file(name).async('string')
    if (/ppt-master|skills[\\/]ppt-master|src[\\/]assets[\\/]ppt-master|55c6df11|hugohe3|editorial_bleed|presentation_core|consulting-decision/i.test(content)) {
      xmlOffenders.push(name)
    }
  }
  assert.deepEqual(xmlOffenders, [], 'exported PPTX package XML must not contain ppt-master or internal template identifiers: ' + xmlOffenders.join(','))
  // 用户内容与真实资料来源不删：图表页的 note 与 source 仍在演讲者备注里
  let foundSourceAndNote = false
  for (const n of notesNames) {
    const t = await zip.file(n).async('string')
    if (t.includes('逐季加速增长') && t.includes('财务部确认口径')) foundSourceAndNote = true
  }
  assert.ok(foundSourceAndNote, 'user note and real data source preserved in exported speaker notes')

  const draftExport = await draftOf('export-doc')
  const roundTrip = await page.evaluate(async base64 => {
    const { importSlides } = await import('/src/services/officeSlideImport.ts')
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
    return importSlides(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }))
  }, Buffer.from(savedBytes).toString('base64'))
  assert.equal(roundTrip.slides.length, 4)
  assert.ok(roundTrip.slides[0].elements.some(e => e.text.includes('季度经营分析总结')), 'cover title re-imported as independent editable text box')
  assert.ok((roundTrip.slides[0].shapes?.length ?? 0) >= 1 || (roundTrip.slides[0].elements.length >= 2), 'cover shapes/elements re-imported independently')
  const srcPage2 = draftExport.slides[1]
  const impPage2 = roundTrip.slides[1]
  const srcBody = srcPage2.elements.find(e => e.text.includes('企业客户续约率提升至 92%'))
  const impBody = impPage2.elements.find(e => e.text.includes('企业客户续约率提升至 92%'))
  assert.ok(srcBody && impBody, 'body point exists as standalone text box before and after roundtrip')
  assert.ok(Math.abs(impBody.fontSize - srcBody.fontSize) <= 1, `fontSize roundtrip 1:1 expected, got ${srcBody.fontSize} -> ${impBody.fontSize}`)
  assert.ok(Math.abs(impBody.x - srcBody.x) < 2, `x position roundtrip expected, got ${srcBody.x} -> ${impBody.x}`)
  assert.ok(roundTrip.slides[3].tables?.[0]?.cells?.length >= 2, 'native table re-imported with original rows/cells')
  assert.ok(roundTrip.slides[3].tables[0].cells.flat().some(c => String(c).includes('78%')), 'table cell content preserved after roundtrip')
  await page.evaluate(() => window.__unmountEditor('export-host'))

  void serverSlidesOf
  console.log('Part 4 (R4 PPTX native export/re-import & unit round-trip) passed')
  console.log('ALL unified slide agent browser checks passed')
} finally {
  await browser.close()
}
