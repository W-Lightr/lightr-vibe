// Privacy regression for vision screenshot authorization:
// - Negation / question / quote / ordinary local review never send screenshots, even with legacy media.visionReview=true.
// - Refusal revokes persisted visionReview consent and it never auto-restores on later runs.
// - One-shot "视觉模型复核" button never rewrites persistent media.visionReview; explicit checkbox still authorizes THIS batch's generate review.
// Run against a clean Vite port: node tests/slideVisionConsentBrowser.mjs [port]
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'

const port = process.argv[2] || '1420'
const browser = await chromium.launch({ channel: 'msedge', headless: true })

try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } })
  page.on('pageerror', err => console.error('[pageerror]', err.message))
  page.setDefaultTimeout(20000)

  await page.route('**/office', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html><body></body></html>',
  }))
  await page.goto(`http://localhost:${port}/office`)

  // Install mocks and helper harnesses inside browser
  await page.evaluate(async () => {
    const { lightrAgentService } = await import('/src/services/lightrAgentService.ts')
    const { engineService } = await import('/src/services/engineService.ts')
    const { default: Editor } = await import('/src/views/office/components/SlideEditor.vue')
    const depUrl = name => performance.getEntriesByType('resource').find(r => r.name.includes('/deps/' + name + '.js')).name
    const { createApp, h, ref } = await import(depUrl('vue'))
    const { createPinia } = await import(depUrl('pinia'))
    const { NMessageProvider } = await import(depUrl('naive-ui'))

    // 视觉模型在设置里标记为 supportsVision=true：只要控制器误传 visionReview:true，真实 runVisualReview 就会真的发截图给 complete。
    window.__visionSends = []
    lightrAgentService.get = async () => ({
      provider: 'openai', model: 'mock-vl', apiKey: '', baseUrl: '',
      models: [{ id: 'mock-vl', supportsVision: true }],
    })
    lightrAgentService.complete = async ({ system, prompt, images, allowImages }) => {
      if (allowImages === true || (Array.isArray(images) && images.length > 0)) {
        window.__visionSends.push({ imageCount: (images || []).length, allowImages, promptLength: (prompt || '').length })
        return { text: JSON.stringify({ issues: [] }), model: 'mock-vl', provider: 'mock' }
      }
      if (system && system.includes('只规划“新增”页面')) {
        return { text: JSON.stringify({ topic: '后续续写', pages: [{ kind: 'content', title: '后续新增页', points: ['新增论点一', '新增论点二', '新增论点三'] }] }), model: 'mock', provider: 'mock' }
      }
      // 让 composeAgentPageSvg 收到非 SVG 文本并快速回退到原生模板编译（不外发图片）
      return { text: 'non-svg native template fallback', model: 'mock', provider: 'mock' }
    }

    engineService.list = async () => [{ agentType: 'lightr_agent', name: 'Lightr', enabled: true, available: true }]
    engineService.defaultGet = async () => 'lightr_agent'
    localStorage.setItem('lightr.workspace.office.defaultAgent', 'lightr_agent')

    // 最小有状态 IPC 模拟器（足够真实 SlideEditor 挂载、register/sync 与独立审查）
    const clone = v => (v === null || v === undefined ? v : JSON.parse(JSON.stringify(v)))
    const servers = new Map()
    const getServer = id => {
      if (!servers.has(id)) servers.set(id, { deckId: id, slides: [], activeSlideId: '', revision: 0, updatedAt: Date.now(), design: null })
      return servers.get(id)
    }
    const snap = d => ({ deckId: d.deckId, slides: clone(d.slides), activeSlideId: d.activeSlideId, revision: d.revision, updatedAt: d.updatedAt, design: clone(d.design) })
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
    window.__TAURI_INTERNALS__ = {
      invoke: async (cmd, args) => {
        if (cmd === 'plugin:event|listen') return 1
        if (cmd === 'plugin:event|unlisten') return null
        if (cmd === 'slide_deck_register' || (cmd === 'slide_deck_update' && !args.expectedSlides)) {
          const d = getServer(args.deckId)
          if (JSON.stringify(d.slides) !== JSON.stringify(args.slides)) {
            d.slides = clone(args.slides)
            d.revision += 1
            d.updatedAt = Date.now()
          }
          d.activeSlideId = args.activeSlideId
          return snap(d)
        }
        if (cmd === 'slide_deck_update') {
          const d = getServer(args.deckId)
          if (JSON.stringify(d.slides) !== JSON.stringify(args.expectedSlides)) throw new Error('conflict:update')
          d.slides = clone(args.slides)
          d.activeSlideId = args.activeSlideId
          d.revision += 1
          d.updatedAt = Date.now()
          return snap(d)
        }
        if (cmd === 'slide_deck_get') {
          const d = servers.get(args.deckId)
          return d ? snap(d) : null
        }
        if (cmd === 'slide_deck_apply_pages') {
          const d = getServer(args.deckId)
          const req = clone(args.request)
          const idx = req.targetSlideId ? d.slides.findIndex(p => p.id === req.targetSlideId) : -1
          if (req.mode === 'replace' && idx >= 0) d.slides[idx] = clone(req.pages[0])
          else if (req.mode === 'replace_placeholder') d.slides = clone(req.pages)
          else d.slides.push(...clone(req.pages))
          d.revision += 1
          d.updatedAt = Date.now()
          if (req.design) d.design = clone(req.design)
          return { state: snap(d), applied: true, operationId: req.operationId, revision: d.revision, affectedSlideIds: [req.pages[0].id] }
        }
        if (cmd === 'slide_design_pending') return []
        if (cmd === 'slide_deck_save_design' || cmd === 'slide_deck_activate' || cmd === 'slide_design_ack' || cmd === 'slide_design_complete') return null
        return null
      },
      transformCallback: () => 1,
    }

    const cleanPage = (id, title, text) => ({
      id, title, background: '#FFFFFF', notes: '',
      elements: [{ id: id + '-t', x: 80, y: 100, width: 720, text, fontSize: 30, fill: '#111111', bold: true }],
    })

    // ---------- A. 直接挂载 useSlideCreation（使用默认真实 runVisualReview + 真实 Canvas 截图） ----------
    window.__mountCreation = (resourceId, seedDraft, initialPages) => {
      if (seedDraft) localStorage.setItem('office:slide-creation:v1:' + resourceId, JSON.stringify(seedDraft))
      const host = document.createElement('div')
      document.body.appendChild(host)
      let api
      let pages = clone(initialPages)
      const messages = ref([])
      const comp = {
        setup() {
          const { useSlideCreation } = window.__useSlideCreationMod
          api = useSlideCreation(resourceId, messages, async (page, targetIndex, runId, expected, theme, meta) => {
            const m = meta?.mode ?? 'append'
            if (m === 'create' || m === 'replace_placeholder') pages = [clone(page)]
            else if (m === 'replace') {
              const i = pages.findIndex(p => p.id === (meta?.targetIndex !== undefined ? (pages[meta.targetIndex]?.id ?? page.id) : page.id))
              const ti = i >= 0 ? i : pages.findIndex(p => p.id === page.id)
              if (ti >= 0) pages[ti] = clone(page)
              else pages.push(clone(page))
            } else {
              const pos = Math.max(0, Math.min(pages.length, meta?.targetIndex ?? pages.length))
              if (!pages.some(p => p.id === page.id)) pages.splice(pos, 0, clone(page))
            }
          }, {
            getSlides: () => pages,
            getActiveSlideId: () => pages[0]?.id ?? '',
            updateDesign: () => undefined,
            isEditorActive: () => true,
          })
          return () => h('div', { 'data-creation-harness': resourceId })
        },
      }
      const app = createApp(comp)
      app.use(createPinia())
      app.mount(host)
      const handle = { app, host, get api() { return api } }
      window.__harnesses ??= new Map()
      window.__harnesses.set(resourceId, handle)
      return true
    }

    window.__unmountCreation = (resourceId) => {
      const hdl = window.__harnesses.get(resourceId)
      if (!hdl) return
      hdl.app.unmount()
      hdl.host.remove()
      window.__harnesses.delete(resourceId)
    }

    // ---------- B. 挂载真实 SlideEditor（含 OfficeAiPanel 与卡片按钮） ----------
    window.__mountRealEditor = (docId) => {
      const host = document.createElement('div')
      host.setAttribute('data-ui-host', docId)
      host.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;width:100vw;height:100vh;z-index:50;background:white;'
      document.body.style.margin = '0'
      document.body.appendChild(host)
      const app = createApp({
        render: () => h(NMessageProvider, null, { default: () => h(Editor, { active: true, docId, title: '隐私测试-' + docId }) }),
      })
      app.use(createPinia())
      app.mount(host)
      window.__uiMounts ??= new Map()
      window.__uiMounts.set(docId, { app, host })
    }
    window.__unmountRealEditor = (docId) => {
      const m = window.__uiMounts.get(docId)
      if (!m) return
      m.app.unmount()
      m.host.remove()
      window.__uiMounts.delete(docId)
    }

    window.__cleanPages = () => [
      cleanPage('vp-1', '第一页结论', '核心观点清晰可读，不遮挡不重叠'),
      cleanPage('vp-2', '第二页进展', '下一步行动安排明确可执行'),
    ]

    // 预加载 useSlideCreation 模块供同步 setup 使用
    window.__useSlideCreationMod = await import('/src/views/office/components/useSlideCreation.ts')
  })

  // =====================================================================
  // Part A: 控制器级真实 runVisualReview（截图真实生成，模型 supportsVision=true）验证无外发与撤回
  // =====================================================================
  const seedBase = (over = {}) => ({
    runId: 'seed-run-1',
    progress: 0,
    history: [],
    transcript: [],
    issues: [],
    usedMedia: {},
    media: { svg: true, gallery: false, web: false, generate: false, density: 'medium', visionReview: true },
    design: null,
    operation: null,
    handledRequestIds: [],
    reviewReport: null,
    spec: null,
    samples: [],
    stage: 'done',
    note: '',
    ...over,
  })

  // A1: 旧持久 media.visionReview=true 在重开恢复时即被清理为 false
  await page.evaluate(async seed => {
    window.__mountCreation('vp-restore', seed, window.__cleanPages())
    await window.__harnesses.get('vp-restore').api.ready
  }, seedBase())
  const restoreState = await page.evaluate(() => {
    const api = window.__harnesses.get('vp-restore').api
    return { memVision: api.state.media.visionReview, persisted: JSON.parse(localStorage.getItem('office:slide-creation:v1:vp-restore') || 'null')?.media?.visionReview }
  })
  assert.equal(restoreState.memVision, false, 'restore must not auto-restore legacy media.visionReview=true')
  await page.evaluate(async () => {
    await window.__harnesses.get('vp-restore').api.submit('视觉审查一下排版', [], true)
  })
  assert.equal(await page.evaluate(() => window.__visionSends.length), 0, 'restored local review made zero screenshot calls')
  await page.evaluate(() => window.__unmountCreation('vp-restore'))

  // A2: 实时控制器内即使 media.visionReview=true，否定/疑问/引用/普通本地审查/规则审查按钮均 0 外发；否定撤回持久偏好且后续不恢复
  const liveChecks = await page.evaluate(async (liveSeed) => {
    window.__mountCreation('vp-live', liveSeed, window.__cleanPages())
    const api = window.__harnesses.get('vp-live').api
    await api.ready
    const results = []
    const count = () => window.__visionSends.length
    const persistedVision = () => JSON.parse(localStorage.getItem('office:slide-creation:v1:vp-live') || 'null')?.media?.visionReview ?? null

    const runWithLegacy = async (label, fn) => {
      api.state.media.visionReview = true // 模拟内存里遗留的旧勾选状态
      const before = count()
      await fn()
      results.push({ label, sentDelta: count() - before, memVision: api.state.media.visionReview, persistedVision: persistedVision() })
    }

    await runWithLegacy('negation-do-not-use-vl', () => api.submit('不要用视觉模型审查', [], true))
    await runWithLegacy('negation-local-only-no-screenshot', () => api.submit('只做本地检查，不允许发送截图', [], true))

    // 撤回后即使后续不做显式勾选，后续审查也绝不自动恢复旧授权
    const afterRevokeBefore = count()
    await api.submit('继续检查排版遮挡', [], true)
    await api.action('review')
    results.push({ label: 'post-revoke-no-auto-restore', sentDelta: count() - afterRevokeBefore, memVision: api.state.media.visionReview, persistedVision: persistedVision() })

    await runWithLegacy('question-can-we', () => api.submit('能否用视觉模型检查？', [], true))
    await runWithLegacy('question-may', () => api.submit('可以用视觉模型审查吗？', [], true))
    await runWithLegacy('quote-said', () => api.submit('他说“用视觉模型审查”，这合理吗？', [], true))
    await runWithLegacy('local-review-command', () => api.submit('视觉审查一下排版', [], true))
    await runWithLegacy('occlusion-check', () => api.submit('检查遮挡和对比度', [], true))
    await runWithLegacy('review-button', () => api.action('review'))

    return { results, totalSends: window.__visionSends.length }
  }, seedBase({ media: { svg: true, gallery: false, web: false, generate: false, density: 'medium', visionReview: false } }))

  for (const r of liveChecks.results) {
    assert.equal(r.sentDelta, 0, `must not send screenshots for ${r.label}: ${JSON.stringify(r)}`)
  }
  assert.equal(liveChecks.results[0].memVision, false, 'negation revoked in-memory legacy visionReview=true')
  assert.equal(liveChecks.results[0].persistedVision, false, 'negation persisted visionReview=false')
  assert.equal(liveChecks.results[1].persistedVision, false, 'local-only refusal persisted visionReview=false')
  assert.equal(liveChecks.results[2].persistedVision, false, 'after refusal subsequent checks keep visionReview=false (no auto restore)')
  assert.equal(liveChecks.results.find(r => r.label === 'question-can-we').memVision, true, 'question did not wipe unrelated explicit checkbox preference unnecessarily (and sent 0)')
  assert.equal(liveChecks.totalSends, 0, 'zero vision screenshot model calls across all non-affirmative cases')

  // A3: 一次性按钮“视觉模型复核”当次允许发送，但绝不改写持久 media.visionReview；随后“重新规则审查”不外发
  const oneShot = await page.evaluate(async () => {
    const api = window.__harnesses.get('vp-live').api
    api.state.media.visionReview = false
    const before = window.__visionSends.length
    await api.action('vision-review')
    const afterButton = window.__visionSends.length
    const memAfterButton = api.state.media.visionReview
    const persistedAfterButton = JSON.parse(localStorage.getItem('office:slide-creation:v1:vp-live'))?.media?.visionReview ?? false
    const reportUsedButton = api.state.reviewReport?.visualModelUsed

    await api.action('review')
    const afterRuleReview = window.__visionSends.length

    // 明确肯定聊天指令：同样只授权本次审查，不改写持久勾选
    await api.submit('请用视觉模型复核一下截图', [], true)
    const afterAffirmative = window.__visionSends.length
    const memAfterAffirmative = api.state.media.visionReview

    await api.submit('视觉审查一下排版', [], true)
    return {
      before, afterButton, memAfterButton, persistedAfterButton, reportUsedButton,
      afterRuleReview, afterAffirmative, memAfterAffirmative,
      finalAfterLocal: window.__visionSends.length,
    }
  })
  assert.equal(oneShot.afterButton - oneShot.before, 1, 'explicit one-shot button sent screenshots once via real runVisualReview')
  assert.equal(oneShot.reportUsedButton, true, 'one-shot button report marks visualModelUsed=true when supported')
  assert.equal(oneShot.memAfterButton, false, 'one-shot button did NOT mutate in-memory media.visionReview')
  assert.equal(oneShot.persistedAfterButton, false, 'one-shot button did NOT persist media.visionReview=true')
  assert.equal(oneShot.afterRuleReview, oneShot.afterButton, 'subsequent 规则审查 button did NOT reuse one-shot button authorization')
  assert.equal(oneShot.afterAffirmative - oneShot.afterRuleReview, 1, 'explicit affirmative chat sent once for that review')
  assert.equal(oneShot.memAfterAffirmative, false, 'explicit affirmative chat did NOT rewrite persistent media.visionReview')
  assert.equal(oneShot.finalAfterLocal, oneShot.afterAffirmative, 'later ordinary local review did NOT inherit prior one-shot/affirmative authorization')

  // A4: 显式勾选 checkbox 授权本轮生成复核保留；拒绝后后续新批次无重新勾选不自动恢复
  const previewSpec = await page.evaluate(async () => {
    const { SLIDE_THEMES } = await import('/src/views/office/components/slideTheme.ts')
    const theme = SLIDE_THEMES[0]
    return {
      topic: '本轮复核授权',
      projectType: '', audience: '', focus: [],
      theme, styleId: 'consulting-decision',
      pages: [
        { kind: 'content', title: '本轮复核封面观点', points: ['要点甲', '要点乙'], pageId: 'op1-page0' },
        { kind: 'content', title: '本轮复核第二页', points: ['支撑甲', '支撑乙'], pageId: 'op1-page1' },
      ],
    }
  })
  await page.evaluate(async ({ spec }) => {
    window.__unmountCreation('vp-live')
    const seed = {
      runId: 'op-batch-1', progress: 0, mediaConfirmed: true, history: [], transcript: [], issues: [], usedMedia: {},
      media: { svg: true, gallery: false, web: false, generate: false, density: 'medium', visionReview: false },
      design: null, handledRequestIds: [], reviewReport: null,
      spec,
      operation: {
        kind: 'create', mode: 'create', operationId: 'opbatch001', instruction: '测试本轮复核',
        targetPageIds: [], expectedPages: {}, plannedPageIds: ['opbatch01-p0', 'opbatch01-p1'], committedPageIds: [], styleReused: false,
      },
      stage: 'preview', note: '',
    }
    window.__mountCreation('vp-batch', seed, window.__cleanPages())
    await window.__harnesses.get('vp-batch').api.ready
  }, { spec: previewSpec })

  const batchResult = await page.evaluate(async () => {
    const api = window.__harnesses.get('vp-batch').api
    // 用户在 preview 显式勾选“视觉模型审查截图”复选框
    api.setMedia({ ...api.state.media, visionReview: true })
    const checkedInPreview = api.state.media.visionReview

    const beforeGen = window.__visionSends.length
    await api.action('generate')
    const afterGen = window.__visionSends.length
    const genUsedVision = api.state.reviewReport?.visualModelUsed === true

    // 用户在成稿后明确拒绝/限制截图外发 → 撤回旧勾选
    const beforeDeny = window.__visionSends.length
    await api.submit('不允许发送截图，只做本地检查', [], true)
    const afterDeny = window.__visionSends.length
    const afterDenyPref = api.state.media.visionReview

    // 随后启动新一轮续写批次（无重新勾选）→ 确认大纲 → 直接生成，审查绝不自动恢复视觉外发
    await api.submit('继续生成 1 页', [], true)
    const contOutlineStage = api.state.stage
    await api.action('confirm')
    const contPreviewStage = api.state.stage
    await api.action('generate')
    const afterContBatch = window.__visionSends.length

    return {
      checkedInPreview, beforeGen, afterGen, genUsedVision, genStage: api.state.stage,
      beforeDeny, afterDeny, afterDenyPref,
      contOutlineStage, contPreviewStage, afterContBatch,
      finalPref: api.state.media.visionReview,
      finalPersistedPref: JSON.parse(localStorage.getItem('office:slide-creation:v1:vp-batch'))?.media?.visionReview ?? false,
    }
  })
  assert.equal(batchResult.checkedInPreview, true)
  assert.ok(batchResult.afterGen > batchResult.beforeGen, 'explicitly checked visionReview checkbox still authorizes THIS batch generate review')
  assert.equal(batchResult.genUsedVision, true, 'batch generation report used vision model when explicitly checked')
  assert.equal(batchResult.afterDeny, batchResult.beforeDeny, 'refusal chat performed local-only review with 0 screenshot sends')
  assert.equal(batchResult.afterDenyPref, false, 'refusal revoked batch visionReview preference')
  assert.equal(batchResult.contOutlineStage, 'outline', 'continuation after refusal still routes to new outline: ' + batchResult.contOutlineStage)
  assert.equal(batchResult.contPreviewStage, 'preview')
  assert.equal(batchResult.afterContBatch, batchResult.afterDeny, 'later batch did NOT auto-restore vision screenshots without fresh checkbox')
  assert.equal(batchResult.finalPref, false)
  assert.equal(batchResult.finalPersistedPref, false)

  await page.evaluate(() => window.__unmountCreation('vp-batch'))
  console.log('Part A (controller real runVisualReview privacy, revocation, one-shot button, batch checkbox scope) passed')

  // =====================================================================
  // Part B: 真实 SlideEditor + SlideCreationCard 按钮与聊天输入框端到端点击验证
  // =====================================================================
  const uiSpec = await page.evaluate(async () => {
    const { SLIDE_THEMES } = await import('/src/views/office/components/slideTheme.ts')
    return {
      topic: '隐私UI', projectType: '', audience: '', focus: [], theme: SLIDE_THEMES[0], styleId: 'consulting-decision',
      pages: [
        { kind: 'content', title: '第一页结论', points: ['核心观点清晰可读，不遮挡不重叠'], pageId: 'uip1' },
        { kind: 'content', title: '第二页进展', points: ['下一步行动安排明确可执行'], pageId: 'uip2' },
      ],
    }
  })
  await page.evaluate(({ spec }) => {
    const pages = window.__cleanPages()
    localStorage.setItem('lightr.office.slideDraft.v2.privacy-ui', JSON.stringify({
      version: 1, slides: pages, activeSlideId: pages[0].id, updatedAt: Date.now(), theme: spec.theme, design: null, generation: { runId: 'ui-run', pageIds: pages.map(p => p.id) },
    }))
    // 故意把持久 media.visionReview 设为 true（模拟旧草稿遗留），卡片挂载后“重新规则审查”也不应外发
    localStorage.setItem('office:slide-creation:v1:office-slide-privacy-ui', JSON.stringify({
      runId: 'ui-run', progress: 2, history: ['制作演示'], transcript: [], issues: [], usedMedia: {},
      media: { svg: true, gallery: false, web: false, generate: false, density: 'medium', visionReview: true },
      design: null, operation: null, handledRequestIds: [], reviewReport: null,
      spec, stage: 'done', note: '已完成',
    }))
    window.__mountRealEditor('privacy-ui')
  }, { spec: uiSpec })

  const uiCard = page.locator('[data-ui-host="privacy-ui"] [data-slide-stage="done"]')
  await uiCard.waitFor()
  const countSends = () => page.evaluate(() => window.__visionSends.length)
  const beforeUi = await countSends()

  // 1) “重新规则审查”按钮：0 外发
  await uiCard.getByRole('button', { name: '重新规则审查', exact: true }).click()
  await page.waitForFunction(n => JSON.parse(localStorage.getItem('office:slide-creation:v1:office-slide-privacy-ui'))?.reviewReport != null && window.__visionSends.length === n, beforeUi, { timeout: 15000 }).catch(async () => {
    // 即使 reviewReport 写入与点击存在时序差，多等一会儿仍不得有截图外发
    await page.waitForTimeout(1500)
  })
  await page.waitForTimeout(500)
  assert.equal(await countSends(), beforeUi, 'UI 重新规则审查 button sent zero screenshots even with legacy persisted visionReview=true')

  // 2) “视觉模型复核”一次性按钮：真实发送 1 次，但持久 media.visionReview 保持 false
  await uiCard.getByRole('button', { name: '视觉模型复核', exact: true }).click()
  await page.waitForFunction(n => window.__visionSends.length > n, beforeUi, { timeout: 15000 })
  await page.waitForFunction(() => {
    const s = JSON.parse(localStorage.getItem('office:slide-creation:v1:office-slide-privacy-ui'))
    return s && s.stage === 'done' && s.reviewReport?.visualModelUsed === true
  }, null, { timeout: 15000 })
  const afterOneShotUi = await countSends()
  assert.ok(afterOneShotUi > beforeUi, 'UI 视觉模型复核 button performed one authorized review')
  const persistedUiAfterBtn = await page.evaluate(() => JSON.parse(localStorage.getItem('office:slide-creation:v1:office-slide-privacy-ui')).media.visionReview)
  assert.equal(persistedUiAfterBtn, false, 'UI one-shot button kept persisted media.visionReview=false')

  // 3) 再点“重新规则审查”→ 不外发；聊天输入否定与疑问 → 均不外发
  await uiCard.getByRole('button', { name: '重新规则审查', exact: true }).click()
  await page.waitForTimeout(1200)
  assert.equal(await countSends(), afterOneShotUi, 'rule review button after one-shot vision review still sends 0')

  const chat = page.locator('[data-ui-host="privacy-ui"] textarea[placeholder*="演示内容"]')
  await chat.fill('能否用视觉模型检查？')
  await chat.press('Enter')
  await page.waitForTimeout(1500)
  assert.equal(await countSends(), afterOneShotUi, 'UI chat question 能否用视觉模型检查？ sent 0 screenshots')

  // 先把持久旧偏好写成 true（模拟异常遗留），再发送否定指令 → 0 外发且撤回
  await page.evaluate(() => {
    const key = 'office:slide-creation:v1:office-slide-privacy-ui'
    const s = JSON.parse(localStorage.getItem(key))
    s.media.visionReview = true
    localStorage.setItem(key, JSON.stringify(s))
  })
  await chat.fill('不要用视觉模型审查')
  await chat.press('Enter')
  await page.waitForTimeout(1500)
  assert.equal(await countSends(), afterOneShotUi, 'UI chat denial 不要用视觉模型审查 sent 0 screenshots')

  await page.evaluate(() => window.__unmountRealEditor('privacy-ui'))
  console.log('Part B (real SlideEditor UI buttons and chat input exfiltration regression) passed')
  console.log('ALL vision consent privacy checks passed')
} finally {
  await browser.close()
}
